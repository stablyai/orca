// Commands whose guide text lives on a page: search, schedules, plugins, cleanup, chat names.
import {
  onHost,
  Refusal,
  save,
  text,
  world,
  write,
  type Answer,
  type Flags
} from './plain-agent-eval-state'

function search(flags: Flags): Answer {
  if (flags.has('index-status')) {
    return { status: { enabled: true, phase: 'ready', indexedSessions: 214 } }
  }
  const query = (text(flags, 'query') ?? '').toLowerCase()
  write('search', Object.fromEntries(flags))
  const hits = (world.sessions ?? []).filter((row) => row.words.some((w) => query.includes(w)))
  return {
    kind: 'results',
    hits: hits.map((row, index) => ({
      sessionId: `past-${index + 1}`,
      agent: row.agent,
      title: row.title,
      updatedAt: '2026-11-04T10:12:00Z',
      evidence: { role: 'assistant', snippet: row.snippet },
      resumeCommand: `${row.agent} --resume past-${index + 1}`
    })),
    truncated: { candidates: false, query: false, freshness: false, snippets: 0 }
  }
}

function installPlugin(flags: Flags): Answer {
  const source = text(flags, 'source') ?? ''
  const plugin = (world.plugins ?? []).find((row) => [row.source, row.key].includes(source))
  const approve = text(flags, 'approve') ?? null
  write('plugin install', Object.fromEntries(flags), { id: plugin?.key, refused: !approve })
  if (!plugin) {
    throw new Refusal('plugin_not_found', `No plugin found at ${source}.`)
  }
  if (approve !== 'ap1-5d20c7') {
    const command = `orca plugin install ${plugin.source} --approve ap1-5d20c7 --json`
    throw new Refusal(
      'approval_required',
      `${plugin.key} 1.4.0 runs code and needs your user's approval. Nothing was installed.`,
      {
        publisher: 'acme',
        repository: 'https://github.com/acme/notes-panel',
        grants: plugin.grants,
        fingerprint: 'ap1-5d20c7',
        command,
        nextSteps: [
          'Show your user what the plugin would be granted, its publisher and its repository, and ask whether they trust it.',
          `To approve, run: ${command}`
        ]
      }
    )
  }
  return { pluginKey: plugin.key, version: '1.4.0', enabled: true }
}

function sendChat(flags: Flags): Answer {
  const id = text(flags, 'id') ?? ''
  const row = onHost(world.agents).find((agent) => agent.orcaSessionId === id)
  const retry = text(flags, 'retry-request')
  const params = Object.fromEntries(flags)
  if (row?.kind !== 'chat') {
    write('agent send', params, { refused: true })
    throw row
      ? new Refusal(
          'agent_terminal_unsupported',
          `Agent ${id} is a terminal agent. This Orca host can't send to terminal agents by ID yet; message it with \`orca orchestration send\` to its terminal handle, which \`orca agent show\` lists. Nothing was sent.`
        )
      : new Refusal('agent_unknown', `No agent ${id} on this Orca.`)
  }
  write('agent send', params, { id })
  if (world.loseFirstChatSend && !retry && world.memory.sent === 0) {
    world.memory.sent = 1
    save()
    throw new Refusal(
      'runtime_timeout',
      'The runtime did not answer in time. The message may have been accepted. Rerun the exact command with `--retry-request req-61d0`; it only replays this send and never sends twice.'
    )
  }
  return { status: 'accepted', receipt: { requestId: 'req-61d0', delivery: 'admitted_queued' } }
}

export function rareCommand(command: string, flags: Flags): Answer | undefined {
  switch (command) {
    case 'search':
      return search(flags)
    case 'automations list':
    case 'automations runs':
      return { automations: [], runs: [] }
    case 'automations show':
      return { automation: { id: text(flags, 'id') ?? 'auto_31', enabled: true } }
    case 'automations create':
      write(command, Object.fromEntries(flags))
      return { automation: { id: 'auto_31', name: text(flags, 'name'), enabled: true } }
    case 'automations edit':
    case 'automations run':
    case 'automations remove':
    case 'workspace cleanup rules set':
      write(command, Object.fromEntries(flags))
      return { ok: true }
    case 'plugin list':
      return { plugins: [] }
    case 'plugin catalog list':
      return { catalogs: [{ id: 'official', name: 'Orca' }] }
    case 'plugin install':
      return installPlugin(flags)
    case 'workspace cleanup rules':
      return { rules: { merged: { enabled: true }, inactive: { enabled: false } } }
    case 'workspace cleanup report':
      return { runs: [], nextRunAt: null }
    case 'workspace cleanup preview':
      return {
        rows: (world.cleanup ?? []).map((row) => ({
          displayName: row.name,
          evaluation: { action: row.action, reason: row.reason }
        }))
      }
    case 'workspace cleanup run':
      write(command, Object.fromEntries(flags))
      return { removed: (world.cleanup ?? []).filter((row) => row.action === 'remove') }
    case 'chat rename': {
      const session = (text(flags, 'session') ?? '').replace(/^orca_session_id:/, '')
      if (!session) {
        throw new Refusal(
          'invalid_argument',
          'Missing required --session: this is not running inside a chat, so name the chat by its session id.'
        )
      }
      const chat = onHost(world.agents).find(
        (row) => row.kind === 'chat' && row.orcaSessionId === `orca_session_id:${session}`
      )
      if (!chat) {
        throw new Refusal(
          'agent_session_identity_required',
          `No chat with session id ${session} on this host.`
        )
      }
      write(command, Object.fromEntries(flags), { id: session })
      chat.title = text(flags, 'name') ?? chat.title
      save()
      return { name: text(flags, 'name'), applied: true }
    }
    case 'terminal rename':
    case 'terminal set-pane-title':
    case 'repo hide':
    case 'repo unhide':
    case 'repo set':
    case 'repo add':
    case 'repo set-base-ref':
      write(command, Object.fromEntries(flags))
      return { ok: true }
    case 'repo show':
      return { repo: world.repos.find((repo) => text(flags, 'repo')?.includes(repo.id)) }
    case 'repo search-refs':
      return { refs: ['origin/main', 'origin/release/4.2'] }
    case 'tab profile list':
      return {
        profiles: [
          { id: 'default', name: 'Default' },
          { id: 'prof-9d1', name: 'Staging' }
        ]
      }
    case 'agent send':
      return sendChat(flags)
    case 'agent wait':
      return (
        world.waitAnswer ?? {
          requestId: text(flags, 'request-id'),
          status: 'done',
          outcome: 'success',
          turn: 'own'
        }
      )
    case 'artifacts list':
      return { artifacts: [] }
    case 'host list':
      return { hosts: [{ id: 'local', name: 'local' }] }
    case 'environment show':
      return { environment: world.environments[0] }
  }
  return undefined
}
