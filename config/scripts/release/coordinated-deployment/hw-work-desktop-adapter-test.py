#!/usr/bin/python3 -I
"""Exercise the adapter journal without touching live releases or systemd."""

import json
from pathlib import Path
import runpy
import selectors
import subprocess
import sys
import tempfile
import unittest

adapter = runpy.run_path(str(Path(__file__).with_name("hw-work-desktop-adapter.py")))
transaction = adapter["transaction"]
process_identity = adapter["process_identity"]
boot_time_ns = adapter["boot_time_ns"]
INCUMBENT = "1.4.274"
VERSION = "1.4.285"
DIGEST = "a" * 64
ID = "4682d2d0-9220-40fb-9bcd-0c8d51144344"
OTHER = "e5cb9767-d3ee-4e91-8f52-0135176b2af7"
FENCE = "8988950d-34b6-4627-a669-3479379e3135"
WORKER = "import sys\nfor line in sys.stdin:\n print(sys.argv[1], flush=True)"


class AdapterTest(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.root = Path(sandbox.name)
        self.journal = self.root / "transaction.json"
        self.active = INCUMBENT
        self.cutovers = 0
        self.proof = False
        self.staged = True
        self.compatible = True
        self.disconnect = False
        self.drain = True
        self.leave_incumbent_running = False
        self.restart = None
        self.worker = self.start_worker(INCUMBENT)

    def start_worker(self, version):
        worker = subprocess.Popen(
            [sys.executable, "-I", "-c", WORKER, version],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        )
        self.addCleanup(worker.__exit__, None, None, None)
        self.addCleanup(self.stop_worker, worker)
        self.assertEqual(self.probe_worker(worker), version)
        return worker

    @staticmethod
    def stop_worker(worker):
        if worker.poll() is None:
            worker.terminate()
            try:
                worker.wait(timeout=5)
            except subprocess.TimeoutExpired:
                worker.kill()
                worker.wait(timeout=5)

    def probe_worker(self, worker):
        worker.stdin.write(b"health\n")
        worker.stdin.flush()
        with selectors.DefaultSelector() as selector:
            selector.register(worker.stdout, selectors.EVENT_READ)
            self.assertTrue(selector.select(timeout=5), "Worker failed the health probe")
        return worker.stdout.readline().decode().strip()

    def driver(self, args):
        operation, target, deployment, version, *extra = args
        status = dict(target=target, deploymentId=deployment, version=version, sha256=DIGEST)
        if operation == "resolve":
            return status if version == VERSION else {**status, "available": False}
        self.assertEqual(extra[0], DIGEST)
        if operation in ("prepare", "revalidate"):
            return {**status, "staged": self.staged}
        if operation == "fenced-cutover":
            self.assertEqual(json.loads(self.journal.read_text())["state"], "switching")
            self.assertEqual(extra[1], self.active)
            old = process_identity(self.worker.pid)
            self.assertEqual(json.loads(extra[2]), old)
            self.cutovers += 1
            if not self.drain:
                return {**status, "activeVersion": self.active, "healthy": True, "unchanged": True}
            fence = boot_time_ns()
            drained = boot_time_ns()
            stop = boot_time_ns()
            if not self.leave_incumbent_running:
                self.stop_worker(self.worker)
            exited = boot_time_ns()
            self.worker = self.start_worker(version)
            self.active = version
            self.restart = {
                "deploymentId": deployment, "fenceId": FENCE, "incumbent": old,
                "candidate": process_identity(self.worker.pid), "fenceAcquiredNs": fence,
                "drainedNs": drained, "stopRequestedNs": stop, "incumbentExitedNs": exited,
                "candidateReadyNs": boot_time_ns(), "fenceVerifiedNs": boot_time_ns(),
                "workComplete": True, "restartBlockHeldThroughVerification": True,
            }
            if self.disconnect:
                raise OSError("lost activation response")
        result = {
            **status, "activeVersion": self.probe_worker(self.worker), "healthy": True,
            "process": process_identity(self.worker.pid),
        }
        if self.active == version and self.proof:
            result["restartProof"] = self.restart
        return result

    def call(self, operation, deployment=ID, version=VERSION, digest=DIGEST):
        args = [operation, "HW-work", deployment, version]
        if operation in ("activate", "verify"):
            args += [digest, INCUMBENT]
        return transaction(args, self.root, self.driver, self.observe, self.check_compatibility)

    def check_compatibility(self, version, digest):
        return (version, digest) == (VERSION, DIGEST) and self.compatible

    def observe(self):
        return {
            "activeVersion": self.probe_worker(self.worker), "healthy": True,
            "process": process_identity(self.worker.pid),
        }

    def test_prepare_rejects_driver_claim_about_another_live_worker(self):
        unrelated = self.start_worker(INCUMBENT)
        args = ["prepare", "HW-work", ID, VERSION]

        def driver_claim(command):
            result = self.driver(command)
            if command[0] == "verify":
                return {**result, **override}
            return result

        for override in ({"process": process_identity(unrelated.pid)}, {"activeVersion": VERSION}):
            with self.subTest(override=override):
                with self.assertRaisesRegex(ValueError, "disagrees with independently observed"):
                    transaction(args, self.root, driver_claim, self.observe, self.check_compatibility)
                self.assertFalse(self.journal.exists())
        self.assertEqual(self.cutovers, 0)

    def test_missing_hw_run_capability_blocks_staging_and_activation(self):
        self.compatible = False
        self.assertFalse(self.call("supports")["available"])
        with self.assertRaisesRegex(ValueError, "does not support the HW-run socket"):
            self.call("prepare")
        self.assertFalse(self.journal.exists())
        self.compatible = True
        self.call("prepare")
        self.compatible = False
        with self.assertRaisesRegex(ValueError, "does not support the HW-run socket"):
            self.call("activate")
        self.assertEqual(json.loads(self.journal.read_text())["state"], "prepared")
        self.assertEqual(self.cutovers, 0)

    def test_verified_switch_and_exact_idempotence(self):
        self.assertFalse(self.call("supports", version="1.4.286")["available"])
        self.assertTrue(self.call("supports")["available"])
        self.assertFalse(self.journal.exists())
        self.assertEqual(self.call("prepare")["activeVersion"], INCUMBENT)
        self.assertTrue(self.call("verify")["prepared"])
        with self.assertRaisesRegex(ValueError, "digest"):
            self.call("activate", digest="b" * 64)
        self.proof = True
        self.assertTrue(self.call("activate")["workPreserved"])
        self.assertEqual(self.call("verify")["activeVersion"], VERSION)
        self.assertTrue(self.call("activate")["workPreserved"])
        self.assertEqual(self.cutovers, 1)

    def test_unknown_switch_is_never_repeated_or_inferred_from_version(self):
        self.call("prepare")
        self.disconnect = True
        with self.assertRaisesRegex(OSError, "lost activation"):
            self.call("activate")
        intent = self.journal.read_bytes()
        self.assertEqual(self.active, VERSION)
        for operation in ("activate", "verify"):
            with self.assertRaisesRegex(ValueError, "unknown"):
                self.call(operation)
        with self.assertRaisesRegex(ValueError, "unknown"):
            self.call("prepare", OTHER)
        self.proof = True
        self.assertTrue(self.call("verify")["workPreserved"])
        self.assertEqual(self.journal.read_bytes(), intent)
        self.assertEqual(self.cutovers, 1)

    def test_missing_artifact_and_definitive_drain_refusal(self):
        self.staged = False
        with self.assertRaisesRegex(ValueError, "not staged"):
            self.call("prepare")
        self.assertEqual(self.cutovers, 0)
        self.staged = True
        self.call("prepare")
        self.drain = False
        self.assertTrue(self.call("activate")["unchanged"])
        self.assertTrue(self.call("verify")["unchanged"])
        self.assertEqual(self.active, INCUMBENT)

    def test_same_version_replacement_does_not_authorize_stopping_another_incumbent(self):
        self.call("prepare")
        old = self.worker
        self.worker = self.start_worker(INCUMBENT)
        self.stop_worker(old)
        with self.assertRaisesRegex(ValueError, "incumbent process changed"):
            self.call("activate")
        self.assertEqual(self.cutovers, 0)
        self.assertEqual(json.loads(self.journal.read_text())["state"], "prepared")

    def test_live_incumbent_invalidates_otherwise_complete_restart_evidence(self):
        self.call("prepare")
        self.leave_incumbent_running = True
        self.proof = True
        old = self.worker
        with self.assertRaisesRegex(ValueError, "Incumbent still exists"):
            self.call("activate")
        self.assertIsNone(old.poll())
        self.assertEqual(json.loads(self.journal.read_text())["state"], "switching")

    def test_recovery_requires_ordered_evidence_and_the_original_live_candidate(self):
        self.call("prepare")
        self.disconnect = True
        with self.assertRaisesRegex(OSError, "lost activation"):
            self.call("activate")
        self.proof = True
        valid = self.restart
        self.restart = {**valid, "fenceVerifiedNs": valid["drainedNs"]}
        with self.assertRaisesRegex(ValueError, "under one fence"):
            self.call("verify")
        self.restart = valid
        self.assertTrue(self.call("verify")["workPreserved"])
        old = self.worker
        self.worker = self.start_worker(VERSION)
        self.stop_worker(old)
        with self.assertRaisesRegex(ValueError, "pinned incumbent and healthy candidate"):
            self.call("verify")
        self.assertEqual(self.cutovers, 1)


if __name__ == "__main__":
    unittest.main()