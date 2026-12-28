import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { aiVaultScanIssueText } from '../../../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { AiVaultScanIssueBanners } from './AiVaultScanIssueBanners'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/ledger_snapshots/fixtures/2024_q3_exports'

// A failed scan quotes the transcript path with no spaces, in the narrow sidebar.
export const longPathScanError = defineFixture({
  width: 320,
  render: () => (
    <AiVaultScanIssueBanners
      scanResult={{
        sessions: [],
        scannedAt: '2024-09-01T00:00:00.000Z',
        issues: [
          {
            agent: 'claude',
            kind: 'host',
            path: LONG_PATH,
            message: `ENOENT: no such file or directory, scandir '${LONG_PATH}'`
          },
          {
            agent: 'claude',
            path: `${LONG_PATH}/session_transcript.jsonl`,
            message: `EACCES: permission denied, open '${LONG_PATH}/session_transcript.jsonl'`
          }
        ]
      }}
    />
  )
})

// Duplicate notices from shared SQLite readers collapse to one dismissible row.
export const dedupedDismissibleNotice = defineFixture({
  width: 320,
  render: () => (
    <AiVaultScanIssueBanners
      scanResult={{
        sessions: [],
        scannedAt: '2024-09-01T00:00:00.000Z',
        issues: [
          {
            agent: 'opencode',
            kind: 'scope',
            path: '/home/dev/.local/share/opencode/opencode.db',
            ...aiVaultScanIssueText('openCodeScannerUnavailable')
          },
          {
            agent: 'opencode2',
            kind: 'scope',
            path: '/home/dev/.local/share/opencode/opencode-local.db',
            ...aiVaultScanIssueText('openCodeScannerUnavailable')
          }
        ]
      }}
    />
  )
})
