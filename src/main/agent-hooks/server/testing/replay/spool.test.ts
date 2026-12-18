import { describe, expect, it } from 'vitest'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AGENT_HOOK_SPOOL_MAX_FILES,
  drainAgentHookSpoolAsync,
  launchTokenHash,
  type SpoolRecord
} from '../../../../../shared/agent-hook-listener/transport/agent-hook-spool'
import type { AgentHookEventPayload } from '../../../../../shared/agent-hook-listener/listener-event'
import { transcriptPollUpdate } from '../../../../../shared/agent-hook-listener/transcript-poll-policy'
import { stampReplayedHookTimestamp } from '../../server-types'
import { AgentHookServer } from '../../agent-hook-server'

import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'

it('keeps the replayed lead receipt time across child hooks and roster polls', () => {
  const row: AgentHookEventPayload = {
    paneKey: 'tab:pane',
    connectionId: null,
    isReplay: true,
    payload: {
      agentType: 'codex',
      state: 'done',
      prompt: '',
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 10 }
    }
  }
  const stamped = stampReplayedHookTimestamp(row, 20)
  expect(stamped.payload.mainAgent?.stateStartedAt).toBe(20)
  expect
    .soft(
      stampReplayedHookTimestamp({ ...row, toolAgentId: 'child' }, 30, stamped).payload.mainAgent
        ?.stateStartedAt
    )
    .toBe(20)
  expect
    .soft(
      transcriptPollUpdate('codex', stamped, {
        ...row,
        payload: { ...row.payload, subagents: [{ id: 'child', state: 'idle', startedAt: 15 }] }
      })?.payload.mainAgent?.stateStartedAt
    )
    .toBe(20)
})

describe('agent hook spool', () => {
  it('waits for a newline before replaying a complete-looking final record', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-spool-unterminated-'))
    const spool = join(dir, 'spool')
    mkdirSync(spool)
    const file = join(spool, 'pane-live.jsonl')
    const record = JSON.stringify({
      paneKey: 'tab:live',
      source: 'codex',
      receivedAt: Date.now(),
      payload: { state: 'done' }
    })
    writeFileSync(file, record)
    const ingested: SpoolRecord[] = []
    const options = {
      endpointDir: dir,
      getPersistedLaunchTokenHash: () => undefined,
      ingest: (value: SpoolRecord) => {
        ingested.push(value)
      }
    }
    expect(await drainAgentHookSpoolAsync(options)).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(record)

    appendFileSync(file, '\n')
    expect(await drainAgentHookSpoolAsync(options)).toBe(1)
    expect(ingested).toHaveLength(1)
    expect(readFileSync(file)).toHaveLength(0)
  })

  it('does not let historical empty pane files starve newer records', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-spool-empty-files-'))
    const spool = join(dir, 'spool')
    mkdirSync(spool)
    for (let index = 0; index < AGENT_HOOK_SPOOL_MAX_FILES; index += 1) {
      writeFileSync(join(spool, `pane-empty-${index}.jsonl`), '')
    }
    const live = join(spool, 'pane-live.jsonl')
    writeFileSync(
      live,
      `\n${JSON.stringify({ paneKey: 'tab:live', source: 'codex', receivedAt: Date.now(), payload: { state: 'done' } })}\n`
    )
    const ingested: SpoolRecord[] = []
    await drainAgentHookSpoolAsync({
      endpointDir: dir,
      getPersistedLaunchTokenHash: () => undefined,
      ingest: (record) => {
        ingested.push(record)
      }
    })
    expect(ingested).toHaveLength(1)
    expect(ingested[0]?.paneKey).toBe('tab:live')
  })

  it('rejects stale launch tokens before ingest and truncates in place', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-spool-'))
    const spool = join(dir, 'spool')
    mkdirSync(spool)
    const file = join(spool, 'pane-1.jsonl')
    writeFileSync(
      file,
      `\n${JSON.stringify({ paneKey: 'tab:1', source: 'codex', launchToken: 'old', receivedAt: Date.now(), payload: { state: 'done' } })}\n`
    )
    const inode = statSync(file).ino
    const ingested: unknown[] = []
    await drainAgentHookSpoolAsync({
      endpointDir: dir,
      getPersistedLaunchTokenHash: () => launchTokenHash('new')!,
      ingest: (record) => {
        ingested.push(record)
      }
    })
    expect(ingested).toHaveLength(0)
    expect(readFileSync(file)).toHaveLength(0)
    expect(statSync(file).ino).toBe(inode)
  })

  it('rejects a stale remote replay against the hydrated launch-token fence', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-spool-remote-fence-'))
    const paneKey = makePaneKey('tab-remote-fence', '00000000-0000-4000-8000-000000000003')
    const first = new AgentHookServer()
    const second = new AgentHookServer()
    try {
      await first.start({ env: 'production', userDataPath })
      first.ingestRemote(
        {
          paneKey,
          source: 'codex',
          launchToken: 'old-generation',
          payload: { state: 'working', agentType: 'codex', prompt: 'old' }
        },
        'ssh-1'
      )
      first.flushStatusPersistSync()
      first.stop()

      await second.start({ env: 'production', userDataPath })
      second.ingestRemote(
        {
          paneKey,
          source: 'codex',
          launchToken: 'new-generation',
          isReplay: true,
          payload: { state: 'done', agentType: 'codex', prompt: 'stale completion' }
        },
        'ssh-2'
      )
      expect(second.getStatusSnapshot()[0]).toMatchObject({
        paneKey,
        state: 'working',
        prompt: 'old'
      })
    } finally {
      first.stop()
      second.stop()
    }
  })
})
