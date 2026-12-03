# Local web fixture recipe

`fixture.web-app@1` is a registered pipeline operation. It runs a generated two-file web app through the project's Vite build runner and a headless Chromium page driven by Playwright CDP. The fixture makes one assertion on the rendered `output` element at 960 × 640. It uses the existing operation process runner, receipt journal, and fenced report slot.

## Run contract

The host selects an exact `{id, revision, digest}` from the reviewed operation registry. The v3 entry runs against a local managed Git workspace on macOS or Linux with an explicitly installed Node executable, Vite, Playwright and Chromium. Register absolute paths and reviewed digests for their entry files and the runner. The host installation controls these dependencies, including their transitive files. The operation copies and verifies the Node executable and runner before spawn. The runner verifies the other installed entry digests and records the observed Vite and Chromium versions. The caller supplies typed scope and scenario inputs. The registration controls all code, paths and arguments.

| Phase     | Evidence                                                                                                                                                                                                                                                                                                          |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup     | Host installation and runtime IDs, the selected project workspace ID and incarnation, and a fresh disposable folder and Chromium profile. The parent workspace is observed and borrowed.                                                                                                                          |
| Build     | Vite completes a build from bytes written into the disposable folder. The runner records SHA-256 over sorted file names and byte digests for the input files and separately for the output files. The native Run also pins the borrowed Git workspace's real source revision and base commit.                     |
| Readiness | Chromium navigates to the loopback HTTP server. Compare the actual document and script response bytes with the expected bundle, and require the exact loopback port and server instance on both responses. Check the app's version marker and viewport before asserting.                                          |
| Test      | Read the rendered output and compare it with the versioned scenario's expected value. The report records the actual browser, CDP page, profile, viewport, app server and build identities.                                                                                                                        |
| Report    | GL-4 persists the typed result in the execution receipt. GL-6 persists a fenced report marker and verifies its digest. GL-4 acceptance links the execution and effect receipts. Acceptance here confirms the report delivery and binding. The report's test outcome determines whether the test passed or failed. |
| Cleanup   | The runner closes its own loopback listener and Chrome child and checks the disposable folder incarnation before removal. The report marker is a separate authorized cleanup effect that checks its creation claim and exact instance. The durable receipts remain available after cleanup.                       |

The GL-4 invocation's build pin belongs to the admitted pipeline context. The checked fixture build is the artifact digest in `report.buildDigest` paired with `report.observedBuildDigest` and `report.observedRevision`.

| Scenario         | Test outcome | Reason                                                                                                                                                             |
| ---------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pass`           | pass         | The rendered output equals `fixture-ready` on the expected build.                                                                                                  |
| `assertion-fail` | fail         | The same build renders `fixture-ready` when the test expects `different-value`.                                                                                    |
| `stale-build`    | skipped      | A prior build still serves its document and script after the current build finishes. The mismatched response digest blocks readiness and the assertion is skipped. |
| `build-fail`     | fail         | Vite rejects invalid current source while the prior build remains available. The current build digest and assertion are absent.                                    |

A browser or renderer crash after launch is a failure. Missing prerequisites, an unverified target or stale build can block the test. A refused placement is unsupported and untested. A receipt awaiting delivery or acceptance is untested. Cleanup outcome has its own proof fields.

The capability matrix uses `supported`, `partial`, `unavailable` or `unknown` independently of the test outcome (`pass`, `fail`, `skipped` or `untested`). The web adapter uses a disposable headless profile. Browser extensions, native mobile and desktop each have their own unavailable entry. This fixture leaves shared profiles and extension installations outside its custody.

## Reviewed host installation

The recipe defaults to unavailable. Set `ORCA_PIPELINE_WEB_FIXTURE_CONFIG` on the execution host's runtime process to a JSON object with these fields.

| Field                                                                   | Value                                                                                                                              |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `hostInstallationId`                                                    | Exact installation ID of the host that will run the fixture.                                                                       |
| `installation.node`                                                     | `{path, sha256, installationId}` for the reviewed Node executable.                                                                 |
| `installation.runner`                                                   | `{path, sha256}` for the reviewed `config/scripts/pipeline-fixtures/web-fixture-runner.mjs`.                                       |
| `installation.vite`, `installation.playwright`, `installation.chromium` | `{path, sha256}` for each reviewed entry point. Use the Vite and Playwright Core package entry files and the Chromium executable.  |
| `projects`                                                              | Map of project IDs to fixture grants. Both `fixture.report.write` and `fixture.report.cleanup` are required for the exact project. |

Use lowercase SHA-256 digests from the reviewed installation. Discovery checks that all five files match their pins and the two executables are runnable. Keep dependencies installed under host custody. Target selection uses the resolved workspace incarnation, an attempt-specific report slot and the runner's disposable loopback and browser state. The request schema accepts the reviewed operation pin and scenario.

## Versioned entry

Use the selected Orca runtime and an authorized workspace.

```sh
orca pipeline web-fixture describe --api-version 3 --input-file scope.json --json
orca pipeline web-fixture run --api-version 3 --input-file request.json --json
orca pipeline web-fixture report --api-version 3 --input-file report-scope.json --json
```

`scope.json` contains `projectId`, `workspaceId`, `expectedInstanceId` and `expectedHostId`. Pass the runtime ID and exact operation pin from `describe` in `request.json` as `expectedRuntimeId` and `operation`, alongside the scope, `recipeVersion: 1`, a stable `requestId` and the scenario. One run request launches the full recipe. To retrieve an existing report after reconnect, pass the same workspace and host scope and the `runId` in `report-scope.json`. The read path accepts a new runtime on the same host installation and returns the original execution identities under the same operation pin and grants. Replay the original request fields including its original `expectedRuntimeId`. A new request ID starts a new Run with the current runtime ID. Each Run borrows the same verified workspace independently.

The local Run owner can cancel the active invocation with the scoped native `pipeline.v2.pause` command using the current Run revision. Pause commits before the runtime aborts the GL-4 owner signal. An effect delivered before cancellation can be recovered from the original report receipt and cleaned through its creation claim. A client disconnect leaves execution under the Run owner. Replay and report can resolve a lost effect reply or complete owned marker cleanup. A hard crash can leave the runner folder, a process, or a claim unresolved. The report's `untested` outcome and absence of cleanup evidence preserve that uncertainty. A Run admitted before the first operation receipt returns an untested refusal with its `runId` on replay.

## Native ownership and events

The native store uses a per-Run storage key for this borrowed-workspace lane and retains the exact workspace identity in the Run and receipts. Fixture Runs reserve one native invocation. Replay and report recover through the same fixture adapter and receipts.

The adapter uses GL-3 canonical JSON, the GL-4 operation registry, journal and process stage, and the GL-6 fenced report authority. The authorized [event stream](pipeline-event-stream.md) links committed operation and resource facts by `(origin, factId, runId, digest)`. Read report bodies through the scoped report command.

## Local verification

```sh
ORCA_BACKGROUND_LAUNCH=1 ORCA_WEB_FIXTURE_CHROMIUM="/absolute/path/to/Chrome" \
  timeout 900 pnpm test src/main/runtime/pipelines/v3/pipeline-web-fixture.test.ts --maxWorkers=2
```

The operation smoke runs the four scenarios through Vite and headless Chromium with disposable SQLite resource and receipt stores. The assembled native API was also exercised on macOS arm64 with a disposable Git repository and SQLite store. It covered absent and incomplete grants, wrong host and operation pins, an assertion failure on a second Run in the same workspace, a lost reply after delivery, report and replay on a reopened store, and owner cancellation after report delivery with exact cleanup. Linux has no qualification from this check. The v3 entry leaves folder, Windows, mobile and remote-host placement unavailable.
