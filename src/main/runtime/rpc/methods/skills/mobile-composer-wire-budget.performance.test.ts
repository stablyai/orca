// Perf contract for #59627: bounds mobile composer skills.discover & agentSession.commands wire bytes,
// locks in OpenCode 1.x classifyPickerCommands description parity, and guards repeat `/` reopen caching.
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionCommandsResult,
  AgentSessionSlashCommand
} from '../../../../../shared/agent-session/agent-session-wire'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  createSettledAgentSessionCommandMenu,
  SETTLED_COMMAND_MENU_TTL_MS
} from '../../../../../shared/agent-session/requests/agent-session-command-menu-query'
import { getNativeChatAgentProfile } from '../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { nativeChatPickerCommands } from '../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { nativeChatPickerScannedSkills } from '../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { buildNativeChatPickerItems } from '../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { MCP_SKILL_NOTICES } from '../../../../../shared/native-chat/input/composer/native-chat-reported-skill'
import { expandCompactSkillDiscovery } from '../../../../../shared/skills/discovery/compact-skill-discovery'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult,
  SkillDiscoverySource
} from '../../../../../shared/skills/discovery/skills'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveReplySnapshot } from '../../workspace-client-views/content-snapshot-id'
import { SESSION } from '../structured-sessions/protocol/structured-agent-session-rpc-client.test-fixture'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../structured-sessions/protocol/structured-agent-session-rpc.test-fixture'
import {
  boundSkillDiscoveryDescriptions,
  compactSkillDiscoveryReply
} from './skills-mobile-projection'

const wireSizes = (payload: unknown): { raw: number; gzip1: number } => {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8')
  return { raw: buf.byteLength, gzip1: gzipSync(buf, { level: 1 }).byteLength }
}

const makeSource = (
  id: string,
  path: string,
  owner: SkillDiscoverySource['owner'],
  sourceKind: SkillDiscoverySource['sourceKind'] = 'home',
  pluginName?: string
): SkillDiscoverySource => ({
  id,
  label: id,
  path,
  sourceKind,
  providers: owner === 'claude' ? ['claude'] : owner === 'codex' ? ['codex'] : ['agent-skills'],
  owner,
  exists: true,
  ...(pluginName ? { pluginName } : {})
})

const makeSkill = (
  src: SkillDiscoverySource,
  name: string,
  folder: string,
  description: string
): DiscoveredSkill => {
  const sep = src.path.includes('\\') ? '\\' : '/'
  const directoryPath = `${src.path}${sep}${folder}`
  const skillFilePath = `${directoryPath}${sep}SKILL.md`
  return {
    id: `${src.sourceKind}:${skillFilePath}`,
    name,
    description,
    providers: src.providers,
    sourceKind: src.sourceKind,
    sourceLabel: src.label,
    ...(src.pluginName ? { pluginName: src.pluginName } : {}),
    rootPath: src.path,
    rootPaths: [src.path],
    directoryPath,
    skillFilePath,
    installed: true,
    updatedAt: 1_700_000_000_000
  }
}

function makeHeavySkillDiscovery(): SkillDiscoveryResult {
  const homeShared = makeSource('home-shared', '/Users/dev/.agents/skills', null)
  const homeClaude = makeSource('home-claude', '/Users/dev/.claude/skills', 'claude')
  const homeOpencode = makeSource('home-opencode', '/Users/dev/.opencode/skills', 'opencode')
  const homeCodex = makeSource('home-codex', '/Users/dev/.codex/skills', 'codex')
  const pluginClaude = makeSource(
    'plugin-acme',
    '/Users/dev/.claude/plugins/cache/acme/1.0.0/skills',
    'claude',
    'plugin',
    'acme'
  )
  const sources = [homeShared, homeClaude, homeOpencode, homeCodex, pluginClaude]
  for (let repo = 0; repo < 20; repo += 1) {
    for (const owner of ['claude', 'codex', 'opencode', 'cursor', 'kiro', 'omp', null] as const) {
      const f = owner ?? 'agents'
      sources.push(
        makeSource(`r-${repo}-${f}`, `/Users/dev/orca/ws/p-${repo}/.${f}/skills`, owner, 'repo')
      )
    }
  }
  const owners = [homeShared, homeClaude, homeOpencode, homeCodex]
  const longDesc = `Operational runbook. ${'Extended instructions for agents. '.repeat(14)}`
  const skills = Array.from({ length: 438 }, (_, i) =>
    makeSkill(owners[i % owners.length]!, `skill-${i}-workflow`, `skill-${i}-workflow`, longDesc)
  )
  skills.push(
    makeSkill(pluginClaude, 'Code Review Plugin', 'code-review', 'Review PR diffs.'),
    makeSkill(homeClaude, 'Release Prep Skill', 'release-prep', 'Prepare release notes.')
  )
  return { skills, sources, scannedAt: 1_700_000_123_456 }
}

async function callCommandsRpc(
  commands: AgentSessionSlashCommand[],
  clientKind: 'mobile' | 'runtime'
): Promise<AgentSessionCommandsResult> {
  const host = hostStub()
  host.sessionAgent = vi.fn(() => 'opencode')
  host.readCommands = vi.fn(async () => ({ commands, commandsPending: false }))
  setStructuredAgentSessionHost(host)
  const reply = await call(
    'agentSession.commands',
    { sessionId: SESSION },
    {
      clientKind,
      clientCapabilities: [
        STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
        STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
      ]
    }
  )
  if (!reply.ok || typeof reply.result !== 'object' || reply.result === null) {
    throw new Error('Expected ok agentSession.commands reply')
  }
  return reply.result
}

describe('mobile composer wire-byte budgets and caching (#59627)', () => {
  afterEach(() => {
    clearStructuredHostStub()
    vi.useRealTimers()
  })

  it('bounds skills.discover compact wire bytes, preserves UI fields, and revalidates to ~66 B', () => {
    const full = makeHeavySkillDiscovery()
    expect(wireSizes(full).raw).toBeGreaterThan(350_000)

    const layer1 = boundSkillDiscoveryDescriptions(full)
    expect(layer1.sources).toHaveLength(full.sources.length)
    expect(layer1.skills.every((s) => (s.description?.length ?? 0) <= 240)).toBe(true)

    const compact = compactSkillDiscoveryReply(full, 'claude')
    const first = resolveReplySnapshot(compact, null)
    if ('unchanged' in first || !('snapshotId' in first)) {
      throw new Error('Expected initial compact reply with snapshotId')
    }
    expect(wireSizes(first).raw).toBeLessThan(45_000)
    expect(wireSizes(first).gzip1).toBeLessThan(6_000)
    expect(compact.skills.find((s) => s.name === 'skill-1-workflow')?.directoryPath).toBeUndefined()
    expect(compact.skills.find((s) => s.pluginName === 'acme')?.directoryPath).toBe('code-review')
    expect(compact.skills.find((s) => s.name === 'Release Prep Skill')?.directoryPath).toBe(
      'release-prep'
    )

    const expanded = expandCompactSkillDiscovery(compact.roots, compact.skills)
    const items = buildNativeChatPickerItems(
      [],
      nativeChatPickerScannedSkills(getNativeChatAgentProfile('claude'), expanded),
      '',
      '/',
      undefined,
      Infinity
    )
    expect(items.some((i) => i.kind === 'skill' && i.name === 'acme:code-review')).toBe(true)
    expect(items.some((i) => i.kind === 'skill' && i.name === 'release-prep')).toBe(true)
    expect(expanded.find((s) => s.pluginName === 'acme')?.skillFilePath).toBe(
      '/Users/dev/.claude/plugins/cache/acme/1.0.0/skills/code-review/SKILL.md'
    )

    const winSrc = makeSource('win-codex', 'C:\\Users\\dev\\.codex\\skills', 'codex')
    const winCompact = compactSkillDiscoveryReply(
      { scannedAt: 1, sources: [winSrc], skills: [makeSkill(winSrc, 'deploy', 'deploy', 'D')] },
      'codex'
    )
    expect(winCompact.skills[0]?.skillFilePath).toBe('\\deploy\\SKILL.md')
    expect(expandCompactSkillDiscovery(winCompact.roots, winCompact.skills)[0]?.skillFilePath).toBe(
      'C:\\Users\\dev\\.codex\\skills\\deploy\\SKILL.md'
    )

    const later = compactSkillDiscoveryReply(
      { ...full, scannedAt: full.scannedAt + 90_000 },
      'claude'
    )
    const unchanged = resolveReplySnapshot(later, first.snapshotId)
    expect(unchanged).toEqual({ unchanged: true, snapshotId: first.snapshotId })
    expect(wireSizes(unchanged).raw).toBeLessThanOrEqual(70)
  })

  it('bounds mobile agentSession.commands, omits command paths, and keeps OpenCode 1.x parity', async () => {
    const tail = 'Extra policy guidance. '.repeat(20)
    const rawCommands: AgentSessionSlashCommand[] = [
      {
        name: 'deep-review',
        kind: 'command',
        description: `Run deep code review. ${tail}`,
        path: '/u/deep.md'
      },
      {
        name: 'real-cmd',
        kind: 'command',
        description: `Genuine command. ${tail}`,
        argumentHint: `<t> ${'a '.repeat(50)}`,
        path: '/u/real.md'
      },
      {
        name: 'picked-skill',
        kind: 'skill',
        description: `Skill details. ${tail}`,
        path: '/u/picked/SKILL.md'
      },
      ...Array.from({ length: 80 }, (_, i): AgentSessionSlashCommand => ({
        name: `cmd-${i}`,
        kind: 'command',
        description: `Command ${i}. ${tail}`,
        path: `/u/cmd-${i}.md`
      }))
    ]
    const desktop = await callCommandsRpc(rawCommands, 'runtime')
    const mobile = await callCommandsRpc(rawCommands, 'mobile')

    expect(desktop.commands?.[0]?.path).toBe('/u/deep.md')
    expect(mobile.commands?.[0]?.path).toBeUndefined()
    expect(mobile.commands?.[1]?.argumentHint?.length).toBeLessThanOrEqual(80)
    expect(mobile.commands?.[2]?.path).toBe('/u/picked/SKILL.md')
    expect(mobile.commands?.every((c) => (c.description?.length ?? 0) <= 240)).toBe(true)
    expect(wireSizes(mobile).raw).toBeLessThan(26_000)
    expect(wireSizes(mobile).gzip1).toBeLessThan(4_500)

    const src = makeSource('home-opencode', '/Users/dev/.opencode/skills', 'opencode')
    const compact = compactSkillDiscoveryReply(
      {
        scannedAt: 1,
        sources: [src],
        skills: [
          makeSkill(src, 'deep-review', 'deep-review', `Run   deep\n  code review.\n\n${tail}`)
        ]
      },
      'opencode'
    )
    const classified = nativeChatPickerCommands(
      'opencode',
      (mobile.commands ?? []).map(({ name, description, kindUnspecified }) => ({
        name,
        ...(description ? { description } : {}),
        ...(kindUnspecified ? { kindUnspecified } : {})
      })),
      expandCompactSkillDiscovery(compact.roots, compact.skills)
    )
    expect(classified.find((c) => c.name === 'deep-review')?.kindUnspecified).toBe(true)
    expect(classified.find((c) => c.name === 'real-cmd')?.kindUnspecified).toBeUndefined()
  })

  it('caches settled commands across clean `/` reopens and invalidates on commandsChanged, pending, connecting MCP, failure, or TTL', async () => {
    vi.useFakeTimers()
    let reads = 0
    const replies: (() => Promise<AgentSessionCommandsResult>)[] = []
    const accepted: AgentSessionCommandsResult[] = []
    const ok = (name: string): AgentSessionCommandsResult => ({
      commands: [{ name, kind: 'command' }],
      commandsPending: false
    })
    const menu = createSettledAgentSessionCommandMenu(
      () => {
        reads += 1
        return replies.shift()!()
      },
      (result) => accepted.push(result)
    )
    const reopenWith = async (
      reply: () => Promise<AgentSessionCommandsResult>,
      expectedReads: number
    ) => {
      replies.push(reply)
      menu.setOpen(true)
      await vi.advanceTimersByTimeAsync(0)
      menu.setOpen(false)
      expect(reads).toBe(expectedReads)
    }

    // Failure, pending, and connecting MCP rows never settle the cache.
    await reopenWith(() => Promise.reject(new Error('offline')), 1)
    await reopenWith(
      () =>
        Promise.resolve({ commands: [{ name: 'clear', kind: 'command' }], commandsPending: true }),
      2
    )
    await reopenWith(
      () =>
        Promise.resolve({
          commands: [
            {
              name: 'mcp:',
              kind: 'skill',
              mcp: true,
              unavailableReason: MCP_SKILL_NOTICES.connecting
            }
          ],
          commandsPending: false
        }),
      3
    )

    // Settled read skips clean `/` reopens within TTL, then re-reads after TTL expiry.
    await reopenWith(() => Promise.resolve(ok('clear')), 4)
    menu.setOpen(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toBe(4)

    menu.setOpen(false)
    await vi.advanceTimersByTimeAsync(SETTLED_COMMAND_MENU_TTL_MS + 1)
    replies.push(() => Promise.resolve(ok('after-ttl')))
    menu.setOpen(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toBe(5)

    // commandsChanged while open re-reads immediately; while closed waits until next open.
    replies.push(() => Promise.resolve(ok('live-update')))
    menu.invalidate()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toBe(6)
    expect(accepted.at(-1)?.commands?.[0]?.name).toBe('live-update')

    menu.setOpen(false)
    menu.invalidate()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toBe(6)

    // Mid-flight invalidation prevents the stale response from settling the cache.
    let resolveStale!: (value: AgentSessionCommandsResult) => void
    replies.push(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve
        })
    )
    menu.setOpen(true)
    expect(reads).toBe(7)
    menu.invalidate()
    resolveStale(ok('stale'))
    await Promise.resolve()
    await Promise.resolve()
    menu.setOpen(false)
    await reopenWith(() => Promise.resolve(ok('fresh')), 8)
    expect(accepted.at(-1)?.commands?.[0]?.name).toBe('fresh')
    menu.dispose()
  })
})
