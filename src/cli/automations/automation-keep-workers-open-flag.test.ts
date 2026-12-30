import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import { AUTOMATION_RUNTIME_CAPABILITIES } from '#shared/automations/automation-runtime-capabilities'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { getRuntimeMetadataPath } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import { parseArgs } from '../arguments/args'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { ORCHESTRATION_WORKER_COMMAND_SPECS } from '../specs/orchestration-worker-specs'
import { RuntimeClient } from '../runtime/client'
import { createBotAutomation } from './automation-bot-create'
import { automationJson, formatAutomationShow } from './automation-format'
import { getKeepWorkersOpenFlag } from './automation-handler-flags'
import { assertAutomationFieldsSupported } from './automation-host-support'

const automationPaths = AUTOMATION_COMMAND_SPECS.map((spec) => spec.path)
const workerPaths = ORCHESTRATION_WORKER_COMMAND_SPECS.map((spec) => spec.path)

function sampleAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'auto-1',
    name: 'Nightly fix',
    prompt: 'Fix lint errors',
    precheck: null,
    agentId: 'codex',
    projectId: 'repo-1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    keepWorkersOpen: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1_700_000_000_000,
    enabled: true,
    nextRunAt: 1_700_000_000_000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

async function withStubRuntimeClient(
  capabilities: readonly string[],
  run: (client: RuntimeClient, calls: string[]) => Promise<void>
): Promise<void> {
  const profile = await mkdtemp(join(tmpdir(), 'orca-auto-cap-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-auto-cap-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const calls: string[] = []
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: { id: string; method: string } = JSON.parse(input)
      calls.push(request.method)
      const result =
        request.method === 'status.get' ? { capabilities } : { automation: sampleAutomation() }
      socket.end(
        `${JSON.stringify({ id: request.id, ok: true, result, _meta: { runtimeId: 'test-rt' } })}\n`
      )
    })
  })
  try {
    server.listen(endpoint)
    await once(server, 'listening')
    await writeFile(
      getRuntimeMetadataPath(profile),
      JSON.stringify({
        runtimeId: 'test-rt',
        pid: process.pid,
        authToken: 'fixture',
        startedAt: 1_700_000_000_000,
        transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
      }),
      { mode: 0o600 }
    )
    const client = new RuntimeClient(profile, 5_000, null, null)
    await run(client, calls)
  } finally {
    server.close()
    await rm(profile, { recursive: true, force: true })
  }
}

describe('CLI keep-workers-open and no-keep-open flags', () => {
  it('parses --keep-workers-open and --no-keep-workers-open on automations create and edit', () => {
    const createParsed = parseArgs(
      [
        'automations',
        'create',
        '--name',
        'Fix',
        '--trigger',
        'daily',
        '--prompt',
        'Run',
        '--provider',
        'codex',
        '--keep-workers-open'
      ],
      automationPaths,
      AUTOMATION_COMMAND_SPECS
    )
    expect(getKeepWorkersOpenFlag(createParsed.flags)).toBe(true)

    const editParsed = parseArgs(
      ['automations', 'edit', 'auto-1', '--no-keep-workers-open'],
      automationPaths,
      AUTOMATION_COMMAND_SPECS
    )
    expect(getKeepWorkersOpenFlag(editParsed.flags)).toBe(false)

    const omitted = parseArgs(
      ['automations', 'edit', 'auto-1', '--name', 'Renamed'],
      automationPaths,
      AUTOMATION_COMMAND_SPECS
    )
    expect(getKeepWorkersOpenFlag(omitted.flags)).toBeUndefined()
  })

  it('rejects conflicting or valued keep-workers-open flags', () => {
    expect(() =>
      getKeepWorkersOpenFlag(
        new Map<string, string | boolean>([
          ['keep-workers-open', true],
          ['no-keep-workers-open', true]
        ])
      )
    ).toThrow(/Use either --keep-workers-open or --no-keep-workers-open, not both/i)

    expect(() =>
      getKeepWorkersOpenFlag(new Map<string, string | boolean>([['keep-workers-open', 'true']]))
    ).toThrow(/--keep-workers-open does not take a value/i)

    expect(() =>
      getKeepWorkersOpenFlag(new Map<string, string | boolean>([['no-keep-workers-open', 'true']]))
    ).toThrow(/--no-keep-workers-open does not take a value/i)
  })

  it('surfaces keepWorkersOpen in show text and JSON output', () => {
    const kept = sampleAutomation({ keepWorkersOpen: true })
    expect(formatAutomationShow({ automation: kept })).toContain('keepWorkersOpen: true')
    expect(automationJson(kept).keepWorkersOpen).toBe(true)

    const defaultAuto = sampleAutomation({ keepWorkersOpen: false })
    expect(formatAutomationShow({ automation: defaultAuto })).toContain('keepWorkersOpen: false')
    expect(automationJson(defaultAuto).keepWorkersOpen).toBe(false)
  })

  it('parses --no-keep-open as a boolean flag on orchestration worker-start', () => {
    const startSpec = ORCHESTRATION_WORKER_COMMAND_SPECS.find(
      (spec) => spec.path.join(' ') === 'orchestration worker-start'
    )
    expect(startSpec?.allowedFlags).toContain('no-keep-open')
    const parsed = parseArgs(
      [
        'orchestration',
        'worker-start',
        '--spec',
        'Run checks',
        '--agent',
        'codex',
        '--no-keep-open',
        '--from',
        'term_coord'
      ],
      workerPaths,
      ORCHESTRATION_WORKER_COMMAND_SPECS
    )
    expect(parsed.flags.get('no-keep-open')).toBe(true)
    expect(parsed.flags.get('from')).toBe('term_coord')
  })

  it('rejects explicit keepWorkersOpen on older hosts while keeping omitted choices compatible', async () => {
    await withStubRuntimeClient([], async (oldClient, calls) => {
      // Omitted keepWorkersOpen stays compatible with older hosts without probing.
      await expect(assertAutomationFieldsSupported(oldClient, {})).resolves.toBeUndefined()
      expect(calls).toEqual([])

      // Explicit true and explicit false are both rejected when the host lacks the capability.
      await expect(
        assertAutomationFieldsSupported(oldClient, { keepWorkersOpen: true })
      ).rejects.toThrow(/keep-workers-open/i)
      await expect(
        assertAutomationFieldsSupported(oldClient, { keepWorkersOpen: false })
      ).rejects.toThrow(/keep-workers-open/i)
    })

    // Capable hosts advertising the runtime capability succeed.
    await withStubRuntimeClient([...AUTOMATION_RUNTIME_CAPABILITIES], async (capableClient) => {
      await expect(
        assertAutomationFieldsSupported(capableClient, { keepWorkersOpen: true })
      ).resolves.toContain('automations.keep-workers-open.v1')
    })
  })

  it('blocks bot automation creation with --keep-workers-open on older hosts before calling automation.create', async () => {
    const bot = makeTestBot({ id: 'bot-1' })
    await withStubRuntimeClient([], async (client, calledMethods) => {
      const flags = new Map<string, string | boolean>([
        ['name', 'Keep open bot rule'],
        ['prompt', 'Check PRs'],
        ['keep-workers-open', true]
      ])

      await expect(
        createBotAutomation(
          client,
          flags,
          { bot, target: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' } },
          { rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', dtstart: 1_700_000_000_000 },
          undefined
        )
      ).rejects.toThrow(/keep-workers-open/i)
      expect(calledMethods).not.toContain('automation.create')

      // Omitting --keep-workers-open stays compatible with older hosts.
      calledMethods.length = 0
      const omittedFlags = new Map<string, string | boolean>([
        ['name', 'Legacy bot rule'],
        ['prompt', 'Check PRs']
      ])
      await expect(
        createBotAutomation(
          client,
          omittedFlags,
          { bot, target: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' } },
          { rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', dtstart: 1_700_000_000_000 },
          undefined
        )
      ).resolves.toMatchObject({
        result: { automation: expect.objectContaining({ id: 'auto-1' }) }
      })
      expect(calledMethods).toEqual(['automation.create'])
    })
  })
})
