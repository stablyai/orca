// Opt-in acceptance check. Both humans must be dedicated test members.
const { randomBytes, randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { callTeam, readClientConfig } = require('../../../../src/main/team/client.ts')

const providers = ['codex', 'claude']
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'needs_review'])

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function selectAgents(directory, selected = {}) {
  return providers.map((provider) => {
    const prefix = selected[provider]?.trim().toLowerCase()
    check(
      !prefix || /^[a-f0-9]{6}$|^[a-f0-9-]{36}$/.test(prefix),
      'Use the six displayed ID characters or the full actor ID.'
    )
    const candidates = directory.agents.filter(
      (agent) =>
        agent.provider === provider &&
        agent.online &&
        agent.published &&
        (!prefix || agent.actorId.startsWith(prefix))
    )
    check(
      candidates.length === 1,
      `Expected one published, online ${provider} bot. Found ${candidates.length}. Check the host or set TEAM_${provider.toUpperCase()}_ACTOR_ID.`
    )
    return candidates[0]
  })
}

async function verify({ owner, peer, selected, beforeSend }) {
  check(
    owner.memberId && peer.memberId && owner.memberId !== peer.memberId,
    'Set ORCA_TEAM_MEMBER_ID and ORCA_TEAM_PEER_ID to two different test members.'
  )
  const directory = await callTeam(owner, 'directory', null)
  const agents = selectAgents(directory, selected)
  const peerDirectory = await callTeam(peer, 'directory', null)
  const mentionIds = agents.map((a) => a.actorId)
  check(
    agents.every((a) =>
      peerDirectory.agents.some(
        (b) => b.actorId === a.actorId && b.published && b.online && b.provider === a.provider
      )
    ),
    'The other member cannot see both shared agents.'
  )

  const marker = randomBytes(6).toString('hex').toUpperCase()
  const { roomId } = await callTeam(owner, 'create', {
    kind: 'group',
    key: randomUUID(),
    title: `Orca live check ${randomUUID().slice(0, 8)}`,
    members: [peer.memberId, ...mentionIds]
  })
  console.log('Group created', roomId)
  const context = {
    clientMessageId: randomUUID(),
    text: `Verification marker = ${marker}`,
    mentionIds: []
  }
  const first = await callTeam(owner, 'send', { roomId, post: context })
  check(first.runs.length === 0, 'An ordinary message triggered a run.')
  const post = {
    clientMessageId: randomUUID(),
    mentionIds,
    text: 'Reply with only ORCA_OK_ immediately followed by the 12-character marker from the previous human message. Keep uppercase. No other text, tools, file access or actions.'
  }
  beforeSend?.({ roomId, context, post })
  const [sent, duplicate] = await Promise.all(
    [0, 1].map(() => callTeam(peer, 'send', { roomId, post }))
  )
  check(
    sent.message.messageId === duplicate.message.messageId &&
      sent.runs.length === 2 &&
      sent.runs.every((run) => duplicate.runs.some((item) => item.runId === run.runId)),
    'The duplicate post was not deduplicated.'
  )
  check(
    mentionIds.every((id) => sent.runs.some((r) => r.agentId === id)),
    'Incorrect routing.'
  )
  console.log('Two members, two runs, one trigger. Waiting for both providers…')
  const deadline = Date.now() + 240000
  let runs = sent.runs
  while (!runs.every((r) => terminal.has(r.status)) && Date.now() < deadline) {
    await delay(800)
    runs = await Promise.all(runs.map(({ runId }) => callTeam(owner, 'run', { runId })))
  }

  const snapshots = await Promise.all(
    [owner, peer].map(async (member) => {
      const messages = []
      const runIds = new Set()
      let after = 0
      for (;;) {
        const page = await callTeam(member, 'events', { roomId, after })
        for (const item of page.events) {
          check(item.seq === ++after && item.roomId === roomId, 'Missing or misrouted event.')
          if (item.kind === 'message.created') messages.push(item.data)
          if (item.kind === 'run.changed') runIds.add(item.data.runId)
        }
        if (!page.hasMore) break
      }
      check(runIds.size === 2, 'Unexpected run count or recursive trigger.')
      return messages
    })
  )
  const [messages, other] = snapshots
  check(
    JSON.stringify(messages) === JSON.stringify(other),
    'The two members received different messages.'
  )
  check(
    messages[0]?.authorId === owner.memberId &&
      messages[1]?.authorId === peer.memberId &&
      messages[1].messageId === sent.message.messageId,
    'Wrong human message order or attribution.'
  )

  console.log('Both member histories match.', messages.length, 'messages.')
  const results = agents.map(({ actorId, provider }) => {
    const run = runs.find((r) => r.agentId === actorId)
    const replies = messages.filter((m) => m.sourceRunId === run.runId)
    const reply = replies[0]
    const passed =
      run.status === 'succeeded' &&
      replies.length === 1 &&
      reply.messageId === run.replyId &&
      reply.authorKind === 'agent' &&
      reply.authorId === actorId &&
      run.triggerId === sent.message.messageId &&
      reply.replyToId === sent.message.messageId &&
      reply.text.trim() === `ORCA_OK_${marker}`
    console.log(provider, passed ? 'PASS' : 'FAIL', run.status, run.reason ?? '', run.runId)
    return passed
  })
  check(
    results.every(Boolean) && messages.length === 4,
    'Dual-agent verification incomplete. Inspect the run IDs before trying again.'
  )
  console.log(
    'PASS Both members saw exactly two correctly attributed replies with the shared marker.'
  )
}

if (require.main === module) {
  const config = readClientConfig()
  if (process.env.ORCA_TEAM_URL && !config) {
    console.error('Check ORCA_TEAM_URL and ORCA_TEAM_MEMBER_ID.')
    process.exitCode = 1
    return
  }
  const url = config?.url ?? 'http://127.0.0.1:8787'
  verify({
    owner: { url, memberId: process.env.ORCA_TEAM_MEMBER_ID?.toLowerCase() },
    peer: { url, memberId: process.env.ORCA_TEAM_PEER_ID?.toLowerCase() },
    selected: { codex: process.env.TEAM_CODEX_ACTOR_ID, claude: process.env.TEAM_CLAUDE_ACTOR_ID }
  }).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}

module.exports = { verify }
