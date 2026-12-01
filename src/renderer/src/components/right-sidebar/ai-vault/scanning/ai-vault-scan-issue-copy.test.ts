import { expect, it } from 'vitest'
import { aiVaultScanIssueText } from '../../../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { aiVaultScanIssueDisplayText } from './ai-vault-scan-issue-copy'

it('renders Orca journal scan issues from their wire code, keeping detail verbatim', () => {
  const unavailable = aiVaultScanIssueText('orcaJournalScannerUnavailable')
  expect(aiVaultScanIssueDisplayText({ ...unavailable, message: 'host copy' })).toBe(
    'Orca chat history was skipped because its scanner could not start.'
  )

  const detail = 'worker exited {{detail}} with code 1'
  const incomplete = aiVaultScanIssueText('orcaJournalScanIncomplete', { detail })
  expect(incomplete.message).toBe(`Orca chat history scan incomplete: ${detail}`)
  expect(aiVaultScanIssueDisplayText({ ...incomplete, message: 'host copy' })).toBe(
    `Orca chat history scan incomplete: ${detail}`
  )
  // Missing detail from a paired host falls back to the host's English text.
  expect(
    aiVaultScanIssueDisplayText({ message: 'host copy', messageCode: 'orcaJournalScanIncomplete' })
  ).toBe('host copy')
})
