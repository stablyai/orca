import { expect, it } from 'vitest'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { OrcaJournalSqliteRequest } from './orca-journal-sqlite-protocol'
import { OrcaJournalSqliteWorkerClient } from './session-scanner-orca-journal-worker'

const dbPath = '/state/orca-journal.sqlite'

async function discoverIssues(
  workerFactory: ConstructorParameters<typeof OrcaJournalSqliteWorkerClient>[0]['workerFactory']
): Promise<AiVaultScanIssue[]> {
  const client = new OrcaJournalSqliteWorkerClient({ workerFactory, log: () => {} })
  const issues: AiVaultScanIssue[] = []
  try {
    expect(await client.discover({ dbPath, issues })).toEqual([])
  } finally {
    client.dispose()
  }
  return issues
}

// kind 'scope' + the db path keep the journal's indexed sessions from being evicted on a failed read.
it('reports a journal worker that cannot start under the Quibo journal code, scoped to the database', async () => {
  const issues = await discoverIssues(() => {
    throw new Error('spawn refused')
  })
  expect(issues).toHaveLength(1)
  expect(issues[0]).toMatchObject({
    agent: 'devin',
    kind: 'scope',
    path: dbPath,
    messageCode: 'orcaJournalScannerUnavailable'
  })
  expect(issues[0].messageDetail).toBeUndefined()
})

it('reports a failed journal discover under the Quibo journal code with the verbatim detail', async () => {
  const issues = await discoverIssues(
    inProcessWorker((request: OrcaJournalSqliteRequest) => ({
      id: request.id,
      ok: true,
      kind: 'orcaJournalParse',
      value: null
    })).factory
  )
  expect(issues).toHaveLength(1)
  expect(issues[0]).toMatchObject({
    agent: 'devin',
    kind: 'scope',
    path: dbPath,
    messageCode: 'orcaJournalScanIncomplete',
    messageDetail: 'Unexpected Quibo journal discover response.'
  })
})
