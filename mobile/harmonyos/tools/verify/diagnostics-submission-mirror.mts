import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  CONNECTION_DIAGNOSTICS_ENDPOINT,
  serializeConnectionDiagnosticsSubmission
} from '../../../src/diagnostics/connection-diagnostics-submission'

// The native diagnostic model bundles the shared submission module; this check reads the module itself.
const model = createRequire(import.meta.url)(
  '../../entry/src/main/ets/vendor/connection-diagnostics.js'
)
// What the page installs as it loads the model: ArkTS has no Web TextEncoder or TextDecoder of its own.
model.installRuntime(
  (value: string) => new URL(value),
  (value: string) => new TextEncoder().encode(value),
  (value: Uint8Array) => new TextDecoder().decode(value)
)

// The same endpoint, and the same body for a submission.
assert.equal(model.CONNECTION_DIAGNOSTICS_ENDPOINT, CONNECTION_DIAGNOSTICS_ENDPOINT)
const submission = {
  report: 'Recent connection history (1 newest event; 0 older omitted):\nclient connected',
  appVersion: '1.4.244',
  platform: 'harmonyos'
}
const body = JSON.parse(model.serializeConnectionDiagnosticsSubmission(submission))
assert.deepEqual(body, JSON.parse(serializeConnectionDiagnosticsSubmission(submission)))
assert.deepEqual(body, {
  feedback: submission.report,
  submissionType: 'connection_diagnostics',
  githubLogin: null,
  githubEmail: null,
  appVersion: '1.4.244',
  platform: 'mobile-harmonyos',
  osRelease: 'unknown',
  arch: 'unknown'
})
console.log('the native diagnostic submission matches the shared module')
