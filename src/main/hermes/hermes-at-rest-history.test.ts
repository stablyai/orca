import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { readHermesChatTranscriptWithAliases } from '../native-chat/transcript-history/hermes/transcript-hermes-sqlite'
import { HERMES_LAUNCH_SPEC } from './hermes-acp-launch-spec'
import {
  adoptedChatWithDb,
  BASE_TS,
  bodyText,
  cleanupHermesAtRestHarnesses,
  compactInPlace,
  insertRow,
  listAllJournalBodies
} from './hermes-at-rest-history.test-fixture'

const adoptedChat = (
  sessionId: string,
  saved: readonly (readonly [string, string | AgentJournalItemBody])[]
) => adoptedChatWithDb(openTestAgentSessionDatabase, sessionId, saved)

const readHermesViaWorkerMock = vi.hoisted(() =>
  vi.fn<
    (
      args: Parameters<typeof readHermesChatTranscriptWithAliases>[0],
      signal?: AbortSignal
    ) => Promise<ReturnType<typeof readHermesChatTranscriptWithAliases>>
  >()
)

vi.mock('../ai-vault/scanners/hermes/session-scanner-hermes-worker', () => ({
  readHermesChatTranscriptWithAliasesViaWorker: (
    args: Parameters<typeof readHermesChatTranscriptWithAliases>[0],
    signal?: AbortSignal
  ) =>
    readHermesViaWorkerMock.getMockImplementation()
      ? readHermesViaWorkerMock(args, signal)
      : Promise.resolve(readHermesChatTranscriptWithAliases(args))
}))

afterEach(async () => {
  readHermesViaWorkerMock.mockReset()
  await cleanupHermesAtRestHarnesses(closeTestAgentSessionDatabase)
})

describe('Hermes at-rest history refresh', () => {
  it('keeps a newer subagent transcript out of an adopted chat after compression', async () => {
    const chat = await adoptedChat('compressed', [['1', 'Before compression']])
    const { db, providerSessionId } = chat
    db.exec('ALTER TABLE sessions ADD COLUMN created_source TEXT')
    db.prepare("UPDATE sessions SET end_reason = 'compression', ended_at = ? WHERE id = ?").run(
      BASE_TS + 2,
      providerSessionId
    )
    const child = db.prepare(
      `INSERT INTO sessions (id, source, created_source, parent_session_id, started_at)
       VALUES (?, 'tui', ?, ?, ?)`
    )
    child.run('continuation', 'tui', providerSessionId, BASE_TS + 3)
    child.run('worker', 'subagent', providerSessionId, BASE_TS + 5)
    const reply = db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'assistant', ?, ?)"
    )
    reply.run(providerSessionId, 'Before compression', BASE_TS + 1)
    reply.run('continuation', 'Actual continuation', BASE_TS + 4)
    reply.run('worker', 'Worker reply', BASE_TS + 6)

    await chat.refresh()

    expect((await listAllJournalBodies(chat.opened.journal)).map(bodyText)).toEqual([
      'Before compression',
      'Actual continuation'
    ])
  })

  it('keeps a slash command in the journal even when the skill exceeds the text limit', async () => {
    const chat = await adoptedChat('skill-command', [['1', 'Ready']])
    const { db, providerSessionId } = chat
    const insert = db.prepare(
      'INSERT INTO messages(session_id, role, content, timestamp) VALUES (?, ?, ?, ?)'
    )
    const header =
      '[IMPORTANT: The user has invoked the "chart" skill, indicating they want you to follow its instructions. The full skill content is loaded below.]'
    const marker =
      'The user has provided the following instruction alongside the skill invocation: '
    const footer =
      '[Skill directory: /skills/chart]\nResolve any relative paths in this skill (e.g. `scripts/foo.js`, `templates/config.yaml`) against that directory, then run them with the terminal tool using the absolute path.'
    const skill = `${header}\n\n${'manual '.repeat(12000)}\n\n${footer}`
    const configBlock = '[Skill config (from ~/.hermes/config.yaml):\n  theme = dark\n]'
    const setupBlock =
      '[Skill setup note: Setup needed before using this skill: missing env $CHART_KEY.]'
    const filesBlock = [
      '[This skill has supporting files (paths relative to the skill directory above):]',
      '- scripts/render.py',
      '',
      'Load any of these with skill_view(name="chart", file_path="<path>"), or run scripts directly by absolute path (e.g. `node /skills/chart/scripts/foo.js`).'
    ].join('\n')
    const legacyFilesBlock = [
      '[This skill has supporting files:]',
      '- scripts/render.py  ->  /skills/chart/scripts/render.py',
      '',
      'Load any of these with skill_view(name="chart", file_path="<path>"), or run scripts directly by absolute path (e.g. `node /skills/chart/scripts/foo.js`).'
    ].join('\n')
    const planRuntimeNote =
      '[Runtime note: Save the markdown plan with write_file to this exact relative path inside the active workspace/backend cwd: .hermes/plans/2026-04-01_120000-chart.md]'
    insert.run(providerSessionId, 'assistant', 'Ready', BASE_TS + 1)
    insert.run(
      providerSessionId,
      'user',
      `${skill}\n\n${configBlock}\n\n${setupBlock}\n\n${filesBlock}\n\n${marker}Summarize the trend\n[Skill directory: example]\n\n[Runtime note: keep the blue series]`,
      BASE_TS + 2
    )
    // An example inside the manual is not an argument to the bare command.
    const bare = `${header}\n\n${marker}Example only\n\n${footer}`
    insert.run(
      providerSessionId,
      'user',
      `${bare}\n\n${configBlock}\n\n${legacyFilesBlock}\n\n${planRuntimeNote}`,
      BASE_TS + 3
    )
    insert.run(
      providerSessionId,
      'user',
      `${bare.replace('"chart"', '"plan"')}\n\n${marker}Ship the release\n\n${planRuntimeNote}`,
      BASE_TS + 4
    )
    insert.run(providerSessionId, 'user', `Quoting: ${header}`, BASE_TS + 5)
    insert.run(providerSessionId, 'assistant', `${header}\n\nExample`, BASE_TS + 6)
    // Hermes joins a later prompt to a turn that was never answered.
    const joinedPrompt = `${bare}\n\nNow plot the sales for March`
    const joinedSkill = `${bare}\n\n${bare.replace('"chart"', '"other"')}\n\n${marker}Ask of other`
    const joinedRuntimeNote = `${bare}\n\n[Runtime note: keep the blue series]`
    const joinedSetupNote = `${bare}\n\n[Skill setup note: keep the blue series]`
    const joinedLooseConfig = `${bare}\n\n[Skill config (chart)\n  color\n]`
    const joinedLooseFiles = `${bare}\n\n[This skill has supporting files\n- chart.csv\n\nLoad any of these /scripts/foo.js\`).`
    insert.run(providerSessionId, 'user', joinedPrompt, BASE_TS + 7)
    insert.run(providerSessionId, 'assistant', 'Done', BASE_TS + 8)
    insert.run(providerSessionId, 'user', joinedSkill, BASE_TS + 9)
    insert.run(providerSessionId, 'user', joinedRuntimeNote, BASE_TS + 10)
    insert.run(providerSessionId, 'user', joinedSetupNote, BASE_TS + 11)
    insert.run(providerSessionId, 'user', joinedLooseConfig, BASE_TS + 12)
    insert.run(providerSessionId, 'user', joinedLooseFiles, BASE_TS + 13)

    await chat.refresh()
    expect((await listAllJournalBodies(chat.opened.journal)).map(bodyText)).toEqual([
      'Ready',
      '/chart Summarize the trend\n[Skill directory: example]\n\n[Runtime note: keep the blue series]',
      '/chart',
      '/plan Ship the release',
      `Quoting: ${header}`,
      `${header}\n\nExample`,
      joinedPrompt,
      'Done',
      joinedSkill,
      joinedRuntimeNote,
      joinedSetupNote,
      joinedLooseConfig,
      joinedLooseFiles
    ])
  })

  it('imports the original image prompt and keeps gateway notes out of the journal', async () => {
    const chat = await adoptedChat('image-prompt', [['1', 'Ready']])
    const { db, providerSessionId } = chat
    db.exec('ALTER TABLE messages ADD COLUMN display_metadata TEXT')
    const insert = db.prepare(
      `INSERT INTO messages(session_id, role, content, timestamp, display_metadata)
       VALUES (?, ?, ?, ?, ?)`
    )
    const user = (n: number, content: string, ask?: string) =>
      insert.run(
        providerSessionId,
        'user',
        content,
        BASE_TS + n,
        JSON.stringify({ typed_ask: ask })
      )
    const note = '[Note: the user is replying from the mobile app.]'
    const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }
    insert.run(providerSessionId, 'assistant', 'Ready', BASE_TS + 1, null)
    user(2, `Read the chart\n[screenshot detail=high]\n${note}`, 'Read the chart')
    user(3, `\u0000json:${JSON.stringify([image, { type: 'text', text: note }])}`, '')
    user(4, `Attachment\n[screenshot]\n${note}`, 'Compare both charts')
    user(5, `Quoting a note\n${note}`)
    const audio = '[audio omitted: not kept in saved history]'
    user(6, audio, '')
    const longAsk = 'x'.repeat(65_537)
    const longParts = [{ type: 'text', text: longAsk }, image, { type: 'text', text: note }]
    user(7, `\u0000json:${JSON.stringify(longParts)}`, longAsk)

    await chat.refresh()
    const texts = (await listAllJournalBodies(chat.opened.journal)).map(bodyText)
    expect(texts.pop()?.slice(-8)).toBe('\n[image]')
    expect(texts).toEqual([
      'Ready',
      'Read the chart\n[screenshot detail=high]',
      '[image]',
      'Compare both charts',
      `Quoting a note\n${note}`,
      audio
    ])
  })

  it('imports the request in a Hermes compaction without recording the handoff as user speech', async () => {
    const chat = await adoptedChat('handoff', [['1', 'Ready']])
    const { db, providerSessionId } = chat
    db.exec('ALTER TABLE messages ADD COLUMN _compressed_summary INTEGER DEFAULT 0')
    const insert = db.prepare(
      `INSERT INTO messages(session_id, role, content, timestamp, _compressed_summary)
       VALUES (?, ?, ?, ?, ?)`
    )
    const end =
      '--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---'
    const summary = `[CONTEXT COMPACTION — REFERENCE ONLY]\n\n${'a'.repeat(70000)}\n\n${end}`
    const frame =
      '[STILL IN PROGRESS — this is the active request, restated after the compaction boundary because it was not finished yet. Continue it; do not start over.]'
    insert.run(providerSessionId, 'assistant', 'Ready', BASE_TS + 1, 0)
    insert.run(providerSessionId, 'user', `${summary}\n\n${frame}\nCheck the inbox`, BASE_TS + 2, 1)
    insert.run(providerSessionId, 'assistant', 'Done', BASE_TS + 3, 0)
    insert.run(providerSessionId, 'user', summary, BASE_TS + 4, 1)
    const parts = [
      { type: 'text', text: '[PRIOR CONTEXT — for reference only; not a new message]\n' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } },
      { type: 'text', text: 'Read this too' },
      { type: 'text', text: `\n\n[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]\n\n${summary}` },
      { type: 'text', text: `\n\n${frame}\nRead this too` }
    ]
    const replayed = [parts[1], { type: 'text', text: `${frame}\nAnd this` }]
    insert.run(providerSessionId, 'user', `\u0000json:${JSON.stringify(parts)}`, BASE_TS + 5, 1)
    insert.run(providerSessionId, 'user', `\u0000json:${JSON.stringify(replayed)}`, BASE_TS + 6, 0)
    insert.run(providerSessionId, 'user', `Quoting a marker\n\n${end}`, BASE_TS + 7, 0)

    await chat.refresh()
    expect((await listAllJournalBodies(chat.opened.journal)).map(bodyText)).toEqual([
      'Ready',
      'Check the inbox',
      'Done',
      '[image]\nRead this too',
      '[image]\nAnd this',
      `Quoting a marker\n\n${end}`
    ])
  })

  it('keeps a Hermes steer with its own words, including when only the sidecar has them', async () => {
    const chat = await adoptedChat('steer', [['1', 'Ready']])
    const { db, providerSessionId } = chat
    db.exec('ALTER TABLE messages ADD COLUMN display_kind TEXT')
    db.exec('ALTER TABLE messages ADD COLUMN api_content TEXT')
    db.exec('ALTER TABLE messages ADD COLUMN _compressed_summary INTEGER DEFAULT 0')
    const insert = db.prepare(
      `INSERT INTO messages(session_id, role, content, timestamp, display_kind, api_content)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    const marker = (text: string) =>
      `[OUT-OF-BAND USER MESSAGE — delivered once]\n${text}\n[/OUT-OF-BAND USER MESSAGE]`
    const steer = (n: number, text: string, sidecar: string | null) =>
      insert.run(providerSessionId, 'user', text, BASE_TS + n, 'steer', sidecar)
    insert.run(providerSessionId, 'assistant', 'Ready', BASE_TS + 1, null, null)
    insert.run(providerSessionId, 'user', 'List all messages', BASE_TS + 2, null, null)
    steer(3, marker('Only unread'), marker('Stale'))
    steer(4, 'List all messages', `Private prefix\n${marker('Include senders')}\nPrivate suffix`)
    insert.run(providerSessionId, 'user', marker('Quoted'), BASE_TS + 5, null, null)
    steer(6, 'Keep this', 'Private context')
    const parts = [{ type: 'text', text: marker('Include dates') }]
    steer(7, `\u0000json:${JSON.stringify(parts)}`, null)
    const summary = `[CONTEXT COMPACTION — REFERENCE ONLY]\n\n${marker('Earlier')}\n\n--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---\n\n`
    steer(8, `${summary}${marker('Later')}`, null)
    insert.run(providerSessionId, 'user', 'Sort by date', BASE_TS + 9, null, null)
    steer(9, `${summary}Sort by date`, `${summary}Sort by date\n${marker('Newest first')}`)
    // Older sidecar corrections inherited both the prompt's slot and its timestamp.
    db.prepare(
      `UPDATE messages SET display_order = 2, timestamp = ?, message_uid = 'row-' || id
       WHERE session_id = ? AND content = 'List all messages'`
    ).run(BASE_TS + 2, providerSessionId)
    db.prepare('UPDATE messages SET display_order = 9 WHERE timestamp = ?').run(BASE_TS + 9)
    // Compaction carries a copy of each correction. Hermes gave copies from before UIDs different ones.
    db.exec('UPDATE messages SET display_order = 100 + id WHERE display_order IS NULL')
    db.prepare(
      `INSERT INTO messages(session_id, role, content, timestamp, display_kind, api_content, display_order, message_uid)
       SELECT session_id, role, content, timestamp, display_kind, api_content, display_order, 'copy-' || id
       FROM messages WHERE session_id = ? AND display_kind = 'steer' ORDER BY id`
    ).run(providerSessionId)
    db.prepare(
      `UPDATE messages SET active = 0, compacted = 1
       WHERE session_id = ? AND display_kind = 'steer' AND message_uid NOT LIKE 'copy-%'`
    ).run(providerSessionId)
    db.exec("UPDATE messages SET _compressed_summary = 1 WHERE content LIKE '[CONTEXT %'")

    await chat.refresh()
    expect((await listAllJournalBodies(chat.opened.journal)).map(bodyText)).toEqual([
      'Ready',
      'List all messages',
      'Only unread',
      'Include senders',
      marker('Quoted'),
      'Keep this',
      'Include dates',
      'Later',
      'Sort by date',
      'Newest first'
    ])
  })

  it('keeps failed Hermes tool results even when the exit code follows a clipped log', async () => {
    const chat = await adoptedChat('tool-status', [['1', 'Run checks']])
    insertRow(chat.db, chat.providerSessionId, 1)
    const tool = chat.db.prepare(
      `INSERT INTO messages (session_id, role, content, tool_call_id, timestamp, display_order, message_uid)
       VALUES (?, 'tool', ?, ?, ?, ?, ?)`
    )
    const results = [
      { output: 'x'.repeat(70000), exit_code: 7 },
      { exit_code: 0, returncode: 1 },
      { ok: false },
      [
        { type: 'image_url' },
        { type: 'text', text: JSON.stringify({ output: 'x'.repeat(70000), exit_code: 7 }) }
      ]
    ]
    results.forEach((result, i) => {
      tool.run(
        chat.providerSessionId,
        (Array.isArray(result) ? '\u0000json:' : '') + JSON.stringify(result),
        `call-${i}`,
        BASE_TS + i + 2,
        i + 2,
        `result-${i}`
      )
    })
    await chat.refresh()
    const bodies = await listAllJournalBodies(chat.opened.journal)
    const blocks = bodies.flatMap((body) =>
      body.kind === 'message' && body.role === 'tool' ? body.blocks : []
    )
    expect(blocks.map((block) => block.type === 'tool-result' && !!block.isError)).toEqual([
      true,
      false,
      true,
      true
    ])
  })

  it('keeps the original tool output when a later compaction archives its shortened copy', async () => {
    const chat = await adoptedChat('tool-carry', [['1', 'message 1']])
    insertRow(chat.db, chat.providerSessionId, 1)
    const tool = chat.db.prepare(
      `INSERT INTO messages (session_id, role, content, tool_call_id, timestamp,
                             display_order, message_uid, active, compacted)
       VALUES (?, 'tool', ?, 'check', ?, ?, 'result', ?, ?)`
    )
    tool.run(chat.providerSessionId, 'All checks passed', BASE_TS + 2, 2, 0, 1)
    tool.run(chat.providerSessionId, 'Shortened', BASE_TS + 2, 3, 0, 1)
    tool.run(chat.providerSessionId, 'Shortened again', BASE_TS + 2, 4, 1, 0)

    await chat.refresh()
    const bodies = await listAllJournalBodies(chat.opened.journal)
    expect(bodies.filter((body) => body.kind === 'message' && body.role === 'tool')).toMatchObject([
      { blocks: [{ type: 'tool-result', callId: 'check', output: 'All checks passed' }] }
    ])
  })

  it('keeps simultaneous legacy tool results separate when a carried copy is removed', async () => {
    const chat = await adoptedChat('parallel-results', [['1', 'message 1']])
    insertRow(chat.db, chat.providerSessionId, 1)
    const result = chat.db.prepare(
      `INSERT INTO messages (session_id, role, content, tool_call_id, timestamp, active, compacted)
       VALUES (?, 'tool', ?, ?, ?, ?, ?)`
    )
    // Older rows have neither a display slot nor a message UID.
    const add = (id: string, active: number, compacted: number) =>
      result.run(chat.providerSessionId, 'ok', id, BASE_TS + 2, active, compacted)
    add('left', 1, 0)
    add('right', 0, 1)
    add('right', 1, 0)
    add('rewound', 0, 1)
    add('rewound', 0, 0)

    await chat.refresh()
    const bodies = await listAllJournalBodies(chat.opened.journal)
    expect(bodies.filter((body) => body.kind === 'message' && body.role === 'tool')).toMatchObject([
      { blocks: [{ type: 'tool-result', callId: 'left', output: 'ok' }] },
      { blocks: [{ type: 'tool-result', callId: 'right', output: 'ok' }] }
    ])
  })

  it.each([
    ['2-row', [['2', 'b']], ['a', 'b'], null, ['a:out-a', 'b:out-b'], ['message 1', 'After']],
    [
      '3-row',
      [['2', 'c']],
      ['a', 'b', 'c'],
      null,
      ['a:out-a', 'b:out-b', 'c:out-c'],
      ['message 1', 'After']
    ],
    [
      'null-call-id',
      [['2', null]],
      ['a', null],
      null,
      ['a:out-a', 'undefined:out-null'],
      ['message 1', 'After']
    ],
    [
      'duplicated',
      [
        ['2', 'b'],
        ['3', 'b']
      ],
      ['a', 'b'],
      null,
      ['a:out-a', 'b:out-b'],
      ['message 1', 'After']
    ],
    [
      'past-saved',
      [['2', 'b']],
      ['a', 'b'],
      ['4', 'Earlier'],
      ['b:out-b'],
      ['message 1', 'Earlier', 'After']
    ]
  ] as const)(
    'repairs folded equal-timestamp tool results in place (%s)',
    async (name, saved, rows, savedReply, expectedTools, expectedTexts) => {
      const id = `folded-tool-${name}`
      const chat = await adoptedChat(id, [
        ['1', 'message 1'],
        ...saved.map(([row, callId]): [string, AgentJournalMessageItem] => [
          row,
          {
            kind: 'message',
            role: 'tool',
            blocks: [
              { type: 'tool-result', output: `out-${callId}`, ...(callId ? { callId } : {}) }
            ]
          }
        ]),
        ...(savedReply ? [savedReply] : [])
      ])
      insertRow(chat.db, chat.providerSessionId, 1)
      const tool = chat.db.prepare(
        `INSERT INTO messages (session_id, role, content, tool_call_id, timestamp, active, compacted)
         VALUES (?, 'tool', ?, ?, ?, 1, 0)`
      )
      for (const callId of rows) {
        tool.run(chat.providerSessionId, `out-${callId}`, callId, BASE_TS + 2)
      }
      const reply = chat.db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'assistant', ?, ?)`
      )
      if (savedReply) {
        reply.run(chat.providerSessionId, savedReply[1], BASE_TS + 3)
      }
      const toolPairs = (bodies: AgentJournalItemBody[]) =>
        bodies.flatMap((body) =>
          body.kind === 'message' && body.role === 'tool'
            ? body.blocks.flatMap((b) =>
                b.type === 'tool-result' ? [`${b.callId}:${b.output}`] : []
              )
            : []
        )
      await chat.refresh()
      HERMES_LAUNCH_SPEC.forgetAtRestHistory?.(id)
      await chat.refresh()
      expect(toolPairs(await listAllJournalBodies(chat.opened.journal))).toEqual(expectedTools)
      reply.run(chat.providerSessionId, 'After', BASE_TS + 4)
      await chat.refresh()
      const bodies = await listAllJournalBodies(chat.opened.journal)
      expect(toolPairs(bodies)).toEqual(expectedTools)
      expect(bodies.filter((b) => b.kind === 'message' && b.role !== 'tool').map(bodyText)).toEqual(
        expectedTexts
      )
    }
  )

  // Rows 3 and 4 are stored again as 5 and 6, then as 7 and 8; a journal may hold any of them.
  it.each([
    [3, 4],
    [5, 6],
    [7, 8]
  ])(
    'adds only new rows, once, to a chat that saved carried rows %i and %i',
    async (user, reply) => {
      const chat = await adoptedChat(`carry-${user}`, [
        ['1', 'message 1'],
        ['2', 'message 2'],
        [`${user}`, 'message 3'],
        [`${reply}:reasoning`, 'reasoning 4'],
        [`${reply}:text`, 'message 4']
      ])
      for (let n = 1; n <= 4; n++) {
        insertRow(chat.db, chat.providerSessionId, n)
      }
      compactInPlace(chat.db, chat.providerSessionId)
      compactInPlace(chat.db, chat.providerSessionId)
      insertRow(chat.db, chat.providerSessionId, 5)
      await chat.refresh()
      insertRow(chat.db, chat.providerSessionId, 6)
      await chat.refresh()

      expect((await listAllJournalBodies(chat.opened.journal)).map(bodyText)).toEqual([
        'message 1',
        'message 2',
        'message 3',
        'reasoning 4',
        'message 4',
        'message 5',
        'message 6'
      ])
    }
  )

  // The newest page holds 256 messages, and row 4 is two of them: it opens that page when the chat
  // ends at 258, and the page before it when the chat ends at 260.
  it.each([
    { last: 258, saved: [['2', 'message 2']] as const, texts: ['message 2', 'message 3'] },
    {
      last: 260,
      saved: [
        ['5', 'message 3'],
        ['6:reasoning', 'reasoning 4'],
        ['6:text', 'message 4']
      ] as const,
      texts: ['message 3']
    }
  ])('adds each row once when the overlap is on an older page, up to $last', async (scenario) => {
    const chat = await adoptedChat(`paged-${scenario.last}`, scenario.saved)
    for (let n = 1; n <= 4; n++) {
      insertRow(chat.db, chat.providerSessionId, n)
    }
    compactInPlace(chat.db, chat.providerSessionId)
    for (let n = 5; n <= scenario.last; n++) {
      insertRow(chat.db, chat.providerSessionId, n)
    }
    await chat.refresh()
    insertRow(chat.db, chat.providerSessionId, scenario.last + 1)
    await chat.refresh()

    expect((await listAllJournalBodies(chat.opened.journal)).map(bodyText)).toEqual([
      ...scenario.texts,
      'reasoning 4',
      'message 4',
      ...Array.from({ length: scenario.last - 3 }, (_, index) => `message ${index + 5}`)
    ])
  })

  it('adds nothing past a row too large for a page, so no message goes missing between', async () => {
    const chat = await adoptedChat('oversized', [['1', 'message 1']])
    for (let n = 1; n <= 3; n++) {
      insertRow(chat.db, chat.providerSessionId, n)
    }
    const toolCalls = JSON.stringify([
      { id: 'call-1', function: { name: 'write_file', arguments: 'x'.repeat(2 * 1024 * 1024) } }
    ])
    chat.db.prepare('UPDATE messages SET tool_calls = ? WHERE id = 2').run(toolCalls)
    await chat.refresh()

    expect((await listAllJournalBodies(chat.opened.journal)).map(bodyText)).toEqual(['message 1'])
  })

  it('adds no older rows after a message sent between two commits of a split import', async () => {
    const chat = await adoptedChat('split', [['1', 'message 1']])
    for (let n = 1; n <= 1_500; n++) {
      insertRow(chat.db, chat.providerSessionId, n)
    }
    const { journal } = chat.opened
    const appendSteps = journal.appendSteps.bind(journal)
    const commits = vi.spyOn(journal, 'appendSteps').mockImplementationOnce(async (...args) => {
      const result = await appendSteps(...args)
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'sent from Orca' }]
      }
      await journal.appendSubmission({
        clientMessageId: 'orca-1',
        body,
        payloadFingerprint: agentSessionSendBodyFingerprint('split', body),
        fence: 1,
        origin: 'client',
        source: { kind: 'user' },
        handoverRecorded: true
      })
      return result
    })
    await chat.refresh()
    await chat.refresh()

    expect(commits).toHaveBeenCalledTimes(1)
    const texts = (await listAllJournalBodies(journal)).map(bodyText)
    expect(texts.slice(0, 3)).toEqual(['message 1', 'message 2', 'message 3'])
    expect(texts.at(-1)).toBe('sent from Orca')
  })

  it.each(['same-open', 'reopen-shifted-boundary'] as const)(
    'stages pending replies on transient straddle read error, then repairs (%s)',
    async (recovery) => {
      const id = `straddle-transient-${recovery}`
      const chat = await adoptedChat(id, [
        ['1', 'Earlier'],
        [
          '2',
          {
            kind: 'message',
            role: 'tool',
            blocks: [{ type: 'tool-result', callId: 'b', output: 'out-b' }]
          }
        ],
        ['256', 'message 256']
      ])
      const { db, providerSessionId } = chat
      const insertMsg = db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp, display_order, message_uid, active, compacted)
         VALUES (?, ?, ?, ?, ?, ?, 1, 0)`
      )
      const insertTool = db.prepare(
        `INSERT INTO messages (session_id, role, content, tool_call_id, timestamp, active, compacted)
         VALUES (?, 'tool', ?, ?, ?, 1, 0)`
      )
      // Rows 1..2 sit on the older page behind the 256-message newest page (rows 3..258).
      insertMsg.run(providerSessionId, 'assistant', 'Earlier', BASE_TS + 1, 1, 'uid-1')
      insertTool.run(providerSessionId, 'out-a', 'a', BASE_TS + 2)
      for (let n = 3; n <= 256; n++) {
        insertMsg.run(
          providerSessionId,
          n % 2 === 1 ? 'user' : 'assistant',
          `message ${n}`,
          BASE_TS + 2,
          n,
          `uid-${n}`
        )
      }
      insertTool.run(providerSessionId, 'out-b', 'b', BASE_TS + 2)
      insertMsg.run(providerSessionId, 'assistant', 'New reply', BASE_TS + 3, 258, 'uid-258')

      let failStraddle = true
      readHermesViaWorkerMock.mockImplementation(async (args) => {
        if (args.olderThan !== undefined && failStraddle) {
          throw new Error('SQLITE_BUSY: database is locked')
        }
        return readHermesChatTranscriptWithAliases(args)
      })

      const toolPairs = (bodies: AgentJournalItemBody[]) =>
        bodies.flatMap((body) =>
          body.kind === 'message' && body.role === 'tool'
            ? body.blocks.flatMap((b) =>
                b.type === 'tool-result' ? [`${b.callId}:${b.output}`] : []
              )
            : []
        )

      await chat.refresh()
      const afterFirst = await listAllJournalBodies(chat.opened.journal)
      expect(
        afterFirst.filter((b) => b.kind === 'message' && b.role !== 'tool').map(bodyText)
      ).toEqual(['Earlier', 'message 256', 'New reply'])
      expect(toolPairs(afterFirst)).toEqual(['b:out-b', 'b:out-b'])

      if (recovery === 'reopen-shifted-boundary') {
        HERMES_LAUNCH_SPEC.forgetAtRestHistory?.(id)
        // Append 255 rows so the newest page now starts at row 258 (BASE_TS + 3 > BASE_TS + 2).
        for (let n = 259; n <= 513; n++) {
          insertMsg.run(
            providerSessionId,
            n % 2 === 1 ? 'user' : 'assistant',
            `message ${n}`,
            BASE_TS + 4,
            n,
            `uid-${n}`
          )
        }
      }
      failStraddle = false
      await chat.refresh()
      const afterSecond = await listAllJournalBodies(chat.opened.journal)
      expect(toolPairs(afterSecond)).toEqual(['a:out-a', 'b:out-b'])
      if (recovery === 'reopen-shifted-boundary') {
        expect(bodyText(afterSecond.at(-1)!)).toBe('message 513')
      }
    }
  )

  it('bounds retries when an older-page straddle read fails persistently', async () => {
    const chat = await adoptedChat('straddle-persistent-error', [
      ['1', 'Earlier'],
      [
        '2',
        {
          kind: 'message',
          role: 'tool',
          blocks: [{ type: 'tool-result', callId: 'b', output: 'out-b' }]
        }
      ],
      ['256', 'message 256']
    ])
    const { db, providerSessionId } = chat
    const insertMsg = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp, display_order, message_uid, active, compacted)
       VALUES (?, ?, ?, ?, ?, ?, 1, 0)`
    )
    const insertTool = db.prepare(
      `INSERT INTO messages (session_id, role, content, tool_call_id, timestamp, active, compacted)
       VALUES (?, 'tool', ?, ?, ?, 1, 0)`
    )
    insertMsg.run(providerSessionId, 'assistant', 'Earlier', BASE_TS + 1, 1, 'uid-1')
    insertTool.run(providerSessionId, 'out-a', 'a', BASE_TS + 2)
    for (let n = 3; n <= 256; n++) {
      insertMsg.run(
        providerSessionId,
        n % 2 === 1 ? 'user' : 'assistant',
        `message ${n}`,
        BASE_TS + 2,
        n,
        `uid-${n}`
      )
    }
    insertTool.run(providerSessionId, 'out-b', 'b', BASE_TS + 2)
    insertMsg.run(providerSessionId, 'assistant', 'New reply', BASE_TS + 3, 258, 'uid-258')

    let failStraddle = true
    readHermesViaWorkerMock.mockImplementation(async (args) => {
      if (args.olderThan !== undefined && failStraddle) {
        throw new Error('SQLITE_CORRUPT: database disk image is malformed')
      }
      return readHermesChatTranscriptWithAliases(args)
    })

    const toolPairs = (bodies: AgentJournalItemBody[]) =>
      bodies.flatMap((body) =>
        body.kind === 'message' && body.role === 'tool'
          ? body.blocks.flatMap((b) =>
              b.type === 'tool-result' ? [`${b.callId}:${b.output}`] : []
            )
          : []
      )

    // Attempt 1 stages pending messages; attempt 2 hits the per-stamp retry cap and caches clean.
    await chat.refresh()
    await chat.refresh()
    failStraddle = false
    await chat.refresh()
    expect(toolPairs(await listAllJournalBodies(chat.opened.journal))).toEqual([
      'b:out-b',
      'b:out-b'
    ])
  })

  it.each(['signal-abort', 'abort-error', 'changed-history'] as const)(
    'propagates %s errors during optional straddle read without staging pending rows',
    async (mode) => {
      const chat = await adoptedChat(`straddle-${mode}`, [
        ['1', 'Earlier'],
        ['256', 'message 256']
      ])
      const { db, providerSessionId } = chat
      const insertMsg = db.prepare(
        `INSERT INTO messages (session_id, role, content, timestamp, display_order, message_uid, active, compacted)
         VALUES (?, ?, ?, ?, ?, ?, 1, 0)`
      )
      const insertTool = db.prepare(
        `INSERT INTO messages (session_id, role, content, tool_call_id, timestamp, active, compacted)
         VALUES (?, 'tool', ?, ?, ?, 1, 0)`
      )
      insertMsg.run(providerSessionId, 'assistant', 'Earlier', BASE_TS + 1, 1, 'uid-1')
      insertTool.run(providerSessionId, 'out-a', 'a', BASE_TS + 2)
      for (let n = 3; n <= 256; n++) {
        insertMsg.run(
          providerSessionId,
          n % 2 === 1 ? 'user' : 'assistant',
          `message ${n}`,
          BASE_TS + 2,
          n,
          `uid-${n}`
        )
      }
      insertTool.run(providerSessionId, 'out-b', 'b', BASE_TS + 2)
      insertMsg.run(providerSessionId, 'assistant', 'New reply', BASE_TS + 3, 258, 'uid-258')

      const controller = new AbortController()
      readHermesViaWorkerMock.mockImplementation(async (args) => {
        if (args.olderThan !== undefined) {
          if (mode === 'signal-abort') {
            controller.abort(new Error('closed'))
            throw new Error('closed')
          }
          if (mode === 'abort-error') {
            throw Object.assign(new Error('aborted'), { name: 'AbortError' })
          }
          // Exercise the real reader's changed-history error when the cursor row disappears mid-walk.
          db.prepare('DELETE FROM messages WHERE session_id = ? AND id = 3').run(providerSessionId)
          return readHermesChatTranscriptWithAliases(args)
        }
        return readHermesChatTranscriptWithAliases(args)
      })

      await chat.refresh(controller.signal)
      expect((await listAllJournalBodies(chat.opened.journal)).map(bodyText)).toEqual([
        'Earlier',
        'message 256'
      ])
    }
  )
})
