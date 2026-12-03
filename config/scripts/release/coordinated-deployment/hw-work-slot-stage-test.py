"""Exercise unpack-only slot staging through the CLI and real dpkg archives."""

import concurrent.futures
import hashlib
import json
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

CLI = Path(__file__).with_name("hw-work-package-stage.mjs").resolve()
VERSION = "1.2.3"
APP = Path("opt/Orca")
SERVER = APP / "resources/orcad-template/orcad-server.js"
SERVER_BYTES = b"// inert packaged server\n"
PIN = hashlib.sha256(SERVER_BYTES).hexdigest()


class SlotStageTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.stage = self.root / "stage"
        self.stage.mkdir(mode=0o700)
        self.sentinel = self.root / "package-ran"
        self.arch = subprocess.check_output(["/usr/bin/dpkg", "--print-architecture"], text=True).strip()

    def package(self, *, escaping_link=False, missing_cli=False):
        source = self.root / "input"
        control = source / "DEBIAN"
        control.mkdir(parents=True)
        (control / "control").write_text(
            f"Package: orca-ide\nVersion: {VERSION}\nArchitecture: {self.arch}\n"
            "Maintainer: Fixture <test@example.invalid>\nDescription: inert slot fixture\n"
        )
        for relative in (Path("DEBIAN/postinst"), APP / "orca-ide", APP / "resources/bin/orca-ide"):
            if missing_cli and relative == APP / "resources/bin/orca-ide":
                continue
            file = source / relative
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(f"#!/bin/sh\nprintf ran > {shlex.quote(str(self.sentinel))}\n")
            file.chmod(0o755)
        server = source / SERVER
        server.parent.mkdir(parents=True)
        server.write_bytes(SERVER_BYTES)
        if escaping_link:
            (source / APP / "outside").symlink_to("../../../../outside-the-slot")
        archive = self.root / "input.deb"
        subprocess.run(
            ["/usr/bin/dpkg-deb", "--build", "--root-owner-group", str(source), str(archive)],
            check=True, stdout=subprocess.DEVNULL, timeout=15,
        )
        self.digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        self.slot = self.stage / f"slot-{VERSION}-{self.arch}-{self.digest}"
        self.archive = self.stage / f"orca-ide-{VERSION}-{self.arch}-{self.digest}.deb"
        result = self.cli("prepare", str(archive))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["serverSha256"], PIN)

    def cli(self, operation, operand):
        return subprocess.run(
            ["node", str(CLI), operation, str(self.stage), VERSION, self.digest, operand],
            capture_output=True, text=True, timeout=20,
        )

    def assert_refused(self, result):
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertIn("staging refused", result.stderr)
        self.assertFalse(self.sentinel.exists())
        self.assertFalse(list(self.stage.glob(".slot-*")))

    def test_concurrent_publication_is_idempotent_and_never_runs_the_package(self):
        self.package()
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.cli("stage-slot", PIN), range(2)))
        for result in results:
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["slot"], str(self.slot))
        self.assertEqual((self.slot / SERVER).read_bytes(), SERVER_BYTES)
        self.assertEqual(
            (self.slot / ".orca-ide-ok").read_text(),
            f"version={VERSION}\nsha256={self.digest}\nserver_sha256={PIN}\n",
        )
        self.assertFalse((self.slot / "DEBIAN").exists())
        self.assertFalse(self.sentinel.exists())

    def test_wrong_pins_never_publish_a_slot(self):
        self.package()
        self.assert_refused(self.cli("stage-slot", "0" * 64))
        self.assertFalse(self.slot.exists())
        with self.archive.open("ab") as file:
            file.write(b"changed")
        self.assert_refused(self.cli("stage-slot", PIN))
        self.assertFalse(self.slot.exists())

    def test_existing_slot_is_not_replaced_when_server_file_changes(self):
        self.package()
        result = self.cli("stage-slot", PIN)
        self.assertEqual(result.returncode, 0, result.stderr)
        server = self.slot / SERVER
        server.write_bytes(b"locally modified")
        self.assert_refused(self.cli("stage-slot", PIN))
        self.assertEqual(server.read_bytes(), b"locally modified")

    def test_escaping_link_is_refused_without_a_partial_slot(self):
        self.package(escaping_link=True)
        self.assert_refused(self.cli("stage-slot", PIN))
        self.assertFalse(self.slot.exists())

    def test_missing_launcher_is_refused_without_a_partial_slot(self):
        self.package(missing_cli=True)
        self.assert_refused(self.cli("stage-slot", PIN))
        self.assertFalse(self.slot.exists())


if __name__ == "__main__":
    unittest.main()