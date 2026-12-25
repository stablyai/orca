import { describe, expect, it, vi } from 'vitest'
import {
  LARK_CARD_MAX_BYTES,
  buildAnswerCard,
  buildNoteCard,
  buildPromptCard,
  buildResolvedPromptCard,
  buildSettledStatusCard,
  buildStatusCard,
  prepareAnswerDelivery,
  serializedCardByteLength
} from './lark-cards'
import { larkCardText } from './lark-card-words'
import { recordLarkTurnActivity, type LarkTurnActivityState } from './lark-turn-progress'

describe('Lark Card JSON 2.0 builder', () => {
  it('builds a compact 1-line working status card with Stop and no collapsible panel', () => {
    const stopValue = { action: 'stop', externalId: 'lark:cli_demo:oc_dm_atlas', turnId: '1' }
    const initial = buildStatusCard({
      statusText: '',
      canStop: true,
      stopValue
    })
    expect(initial.config.summary).toMatchObject({ content: 'Working…' })

    const card = buildStatusCard({
      statusText: 'Editing README.md',
      canStop: true,
      stopValue
    })

    expect(card).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: { content: 'Editing README.md' }
      },
      body: {
        elements: [
          {
            tag: 'column_set',
            flex_mode: 'none',
            horizontal_spacing: '8px',
            columns: [
              {
                tag: 'column',
                width: 'weighted',
                weight: 1,
                vertical_align: 'center',
                elements: [
                  {
                    tag: 'div',
                    icon: { tag: 'standard_icon', token: 'time_outlined', color: 'blue' },
                    text: { tag: 'plain_text', content: 'Editing README.md', lines: 1 }
                  }
                ]
              },
              {
                tag: 'column',
                width: 'auto',
                vertical_align: 'center',
                elements: [
                  {
                    tag: 'button',
                    type: 'default',
                    size: 'tiny',
                    icon: { tag: 'standard_icon', token: 'stop_outlined', color: 'grey' },
                    text: expect.objectContaining({ tag: 'plain_text', content: 'Stop' }),
                    behaviors: [{ type: 'callback', value: stopValue }]
                  }
                ]
              }
            ]
          }
        ]
      }
    })
    expect(JSON.stringify(card)).not.toContain('collapsible_panel')
    expect(JSON.stringify(card)).not.toContain('element_id')
  })

  it('renders explicit plan steps inline as notation markdown with ✓ / ▸ / ○ markers and an 8-step window', () => {
    const stopValue = { action: 'stop', externalId: 'cli_1:oc_1' }
    const card = buildStatusCard({
      statusText: 'Editing README.md',
      steps: [
        { title: 'Check Quick Start links in README.md', status: 'completed' },
        { title: 'Fix typo and broken anchor in README.md', status: 'in_progress' },
        { title: 'Verify headings in CONTRIBUTING.md', status: 'pending' },
        { title: 'Run link check before replying', status: 'pending' }
      ],
      canStop: true,
      stopValue
    })

    expect(card.body.elements).toHaveLength(2)
    expect(card.body.elements[1]).toEqual({
      tag: 'markdown',
      text_size: 'notation',
      content: [
        '<font color="grey">✓ Check Quick Start links in README.md</font>',
        '▸ **Fix typo and broken anchor in README.md**',
        '<font color="grey">○ Verify headings in CONTRIBUTING.md</font>',
        '<font color="grey">○ Run link check before replying</font>'
      ].join('\n')
    })
    expect(JSON.stringify(card)).not.toContain('collapsible_panel')

    const longPlan = Array.from({ length: 12 }, (_, i) => ({
      title: `Step ${i + 1}`,
      status:
        i < 2 ? ('completed' as const) : i === 2 ? ('in_progress' as const) : ('pending' as const)
    }))
    const windowed = buildStatusCard({
      statusText: 'Running tests',
      steps: longPlan,
      canStop: true,
      stopValue
    })
    expect(windowed.body.elements[1]).toEqual({
      tag: 'markdown',
      text_size: 'notation',
      content: [
        '<font color="grey">✓ 1 earlier step</font>',
        '<font color="grey">✓ Step 2</font>',
        '▸ **Step 3**',
        '<font color="grey">○ Step 4</font>',
        '<font color="grey">○ Step 5</font>',
        '<font color="grey">○ Step 6</font>',
        '<font color="grey">○ Step 7</font>',
        '<font color="grey">○ Step 8</font>',
        '<font color="grey">○ Step 9</font>',
        '<font color="grey">○ 3 more</font>'
      ].join('\n')
    })

    const laterPlan = Array.from({ length: 12 }, (_, i) => ({
      title: `Step ${i + 1}`,
      status:
        i < 4 ? ('completed' as const) : i === 4 ? ('in_progress' as const) : ('pending' as const)
    }))
    const laterWindowed = buildStatusCard({ statusText: 'Running tests', steps: laterPlan })
    expect(String(laterWindowed.body.elements[1]?.content)).toMatch(
      /^<font color="grey">✓ 3 earlier steps<\/font>\n<font color="grey">✓ Step 4<\/font>\n▸ \*\*Step 5\*\*[\s\S]*\n<font color="grey">○ 1 more<\/font>$/
    )
  })

  it('builds a clean answer card with answer preview summary', async () => {
    const markdown =
      'The nightly export timed out after **120 s** because the query scans all historical rows.\n\n- **Cause:** Missing date filter.'
    const card = await buildAnswerCard({ markdown, botName: 'Scout' })

    expect(card.schema).toBe('2.0')
    expect(card.config).toEqual({
      wide_screen_mode: true,
      update_multi: true,
      summary: {
        content:
          'The nightly export timed out after 120 s because the query scans all historical rows. Cause: Missing date filter.'
      }
    })
    expect(card.body.elements).toEqual([{ tag: 'markdown', content: markdown }])

    const timed = await buildAnswerCard({ markdown: '```\n```', tookMs: 95_000, botName: 'Scout' })
    expect(timed.config.summary).toEqual({ content: 'Scout' })
    expect(timed.body.elements[1]).toMatchObject({
      content: '<font color="grey">Took 1m 35s</font>',
      i18n_content: { zh_cn: '<font color="grey">用时 1 分 35 秒</font>' }
    })
  })

  it('tracks only the latest activity line and replaces or clears explicit plan steps', () => {
    const state: LarkTurnActivityState = {}
    recordLarkTurnActivity(state, { text: 'Reading README.md' })
    expect(state.currentActivity).toBe('Reading README.md')
    expect(state.planSteps).toBeUndefined()

    recordLarkTurnActivity(state, {
      text: 'Editing README.md',
      steps: [
        { title: 'Check Quick Start links', status: 'completed' },
        { title: 'Fix typo in README.md', status: 'in_progress' }
      ]
    })
    expect(state.currentActivity).toBe('Editing README.md')
    expect(state.planSteps).toEqual([
      { title: 'Check Quick Start links', status: 'completed' },
      { title: 'Fix typo in README.md', status: 'in_progress' }
    ])

    recordLarkTurnActivity(state, { text: 'Running tests' })
    expect(state.currentActivity).toBe('Running tests')
    expect(state.planSteps).toBeUndefined()
  })

  it('clamps top-row status text to one line, escapes markdown in plan titles, and cuts titles at 120 characters', () => {
    const chinese100 = '中'.repeat(100)
    const chinese130 = '文'.repeat(130)
    const card = buildStatusCard({
      statusText: `Running pnpm test ${'src/main/lark/long-file-name.test.ts '.repeat(4)}`,
      steps: [
        {
          title: 'Fix **bold** [x](http://e.com) `code` _em_ ~del~ <at id=all>',
          status: 'in_progress'
        },
        { title: chinese100, status: 'completed' },
        { title: chinese130, status: 'pending' }
      ],
      canStop: true,
      stopValue: { action: 'stop', externalId: 'cli_1:oc_1' }
    })

    expect(card.body.elements[0]).toEqual(
      expect.objectContaining({
        tag: 'column_set',
        columns: expect.arrayContaining([
          expect.objectContaining({
            elements: [
              expect.objectContaining({
                tag: 'div',
                icon: { tag: 'standard_icon', token: 'code_outlined', color: 'blue' },
                text: expect.objectContaining({ tag: 'plain_text', lines: 1 })
              })
            ]
          })
        ])
      })
    )
    expect(card.body.elements[1]).toEqual({
      tag: 'markdown',
      text_size: 'notation',
      content: [
        '▸ **Fix \\*\\*bold\\*\\* \\[x\\]\\(http://e.com\\) \\`code\\` \\_em\\_ \\~del\\~ &lt;at id=all&gt;**',
        `<font color="grey">✓ ${chinese100}</font>`,
        `<font color="grey">○ ${'文'.repeat(119)}…</font>`
      ].join('\n')
    })
  })

  it('bounds 32 KB answer previews and strips table pipes', async () => {
    const adversarialInputs = [
      '['.repeat(32_000),
      `a\n${' \n'.repeat(1021)}x`,
      `${'['.repeat(1020)}](${'a'.repeat(1020)}`,
      '](a)'.repeat(600),
      `${'[a]('.repeat(600)})`,
      '**'.repeat(1024),
      ' | - : '.repeat(500)
    ]
    for (const input of adversarialInputs) {
      const card = await buildAnswerCard({ markdown: input, botName: 'Scout' })
      const previewBytes = Buffer.byteLength(card.config.summary?.content.replace(/…$/, '') ?? '')
      expect(previewBytes).toBeGreaterThan(0)
      expect(previewBytes).toBeLessThanOrEqual(120)
    }

    const blankLinesCard = await buildAnswerCard({
      markdown: `a\n${' \n'.repeat(1021)}x   outside the first 2048 characters`
    })
    expect(blankLinesCard.config.summary?.content).toBe('a x')

    const tableMarkdown = [
      '| Service | Status | Latency |',
      '| --- | :---: | ---: |',
      '| Billing | OK | 42 ms |'
    ].join('\n')
    const tableCard = await buildAnswerCard({ markdown: tableMarkdown, botName: 'Scout' })
    expect(tableCard.config.summary?.content).toBe('Service Status Latency Billing OK 42 ms')
    expect(tableCard.config.summary?.content).not.toContain('|')
    expect(tableCard.config.summary?.content).not.toContain('---')
  })

  it('builds interactive approval/question prompt cards and buttonless resolved cards', () => {
    const prompt = buildPromptCard({
      promptId: 'prompt_1',
      kind: 'approval',
      title: 'Run shell command?',
      body: '`pnpm test`',
      options: [
        { id: 'allow', label: 'Allow', style: 'primary' },
        { id: 'deny', label: 'Deny', style: 'danger' }
      ]
    })
    expect(prompt.schema).toBe('2.0')
    expect(prompt.header?.template).toBe('orange')
    const buttons = prompt.body.elements.filter((el) => el.tag === 'button')
    expect(buttons).toHaveLength(2)

    const resolved = buildResolvedPromptCard({
      title: 'Run shell command?',
      note: { content: '✓ **Allow** · Ada' }
    })
    expect(resolved.body.elements.filter((el) => el.tag === 'button')).toHaveLength(0)
    expect(resolved.header?.template).toBe('grey')
  })

  it('keeps short answers inline and switches answers >24 KB to reply.md file upload with bounded summary card', async () => {
    const shortDelivery = await prepareAnswerDelivery({
      markdown: 'All checks passed.',
      tookMs: 4_000
    })
    expect(shortDelivery.mode).toBe('card')

    const longMarkdown = '飞书回复内容 — '.repeat(3_500)
    expect(Buffer.byteLength(longMarkdown, 'utf-8')).toBeGreaterThan(LARK_CARD_MAX_BYTES)

    const longDelivery = await prepareAnswerDelivery({
      markdown: longMarkdown,
      tookMs: 14_000
    })
    expect(longDelivery.mode).toBe('file_upload')
    if (longDelivery.mode === 'file_upload') {
      expect(longDelivery.fileName).toBe('reply.md')
      expect(longDelivery.fileBytes.toString('utf-8')).toBe(longMarkdown)
      expect(serializedCardByteLength(longDelivery.summaryCard)).toBeLessThanOrEqual(
        LARK_CARD_MAX_BYTES
      )
    }
  })

  it('turns images into links and tables after the fifth into code, and leaves code alone', async () => {
    const contentOf = async (markdown: string, message?: string) =>
      (await buildAnswerCard({ markdown, message })).body.elements[0]?.content
    const table = '| a | b |\n|---|---|\n| 1 | 2 |'
    const five = `${Array(5).fill(table).join('\n\n')}\n\n`

    const untouched = `${five}\`![x](u)\` [link](https://a.test)\n\n\`\`\`\n![x](u)\n${table}\n\`\`\``
    expect(await contentOf(untouched)).toBe(untouched)

    expect(
      await contentOf(
        'A ![chart](https://a.test/c.png "t"), ![](https://a.test/d.png), [![a\\]b](b.svg)](https://a.test)!'
      )
    ).toBe(
      'A [chart](https://a.test/c.png "t"), [https://a.test/d.png](https://a.test/d.png), [a\\]b](https://a.test)!'
    )

    expect(
      await contentOf(
        `${five}| who |\n|---|\n| <at id=ou_amy></at> |\n\n> | q | r |\n> |---|---|\n> | 1 | ![x](u) |\n\nEnd`,
        '<at user_id="ou_amy">Amy</at>'
      )
    ).toBe(
      `${five}\`\`\`\n| who |\n|---|\n| @Amy |\n\`\`\`\n\n> \`\`\`\n> | q | r |\n> |---|---|\n> | 1 | ![x](u) |\n> \`\`\`\n\nEnd`
    )

    const long = await prepareAnswerDelivery({ markdown: `${table}\n\n`.repeat(650) })
    expect(long.mode).toBe('file_upload')
    if (long.mode === 'file_upload') {
      expect(serializedCardByteLength(long.summaryCard)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
    }
  })

  it('keeps an answer nested too deeply to rewrite as written instead of failing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const markdown = `${'>'.repeat(20_000)} ![x](u)`
    const delivery = await prepareAnswerDelivery({ markdown })
    expect(delivery.mode === 'card' && delivery.card.body.elements[0]?.content).toBe(markdown)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it('clips oversized prompt card bodies and titles so approval cards stay within the 24 KB safety cap', () => {
    const oversizedCommand = `python3 -c "${'echo hi; '.repeat(5_000)}"`
    expect(Buffer.byteLength(oversizedCommand, 'utf-8')).toBeGreaterThan(LARK_CARD_MAX_BYTES)
    const card = buildPromptCard({
      promptId: 'prompt_big',
      kind: 'approval',
      title: `Approve ${'X'.repeat(30_000)}`,
      body: oversizedCommand,
      options: [
        { id: 'allow', label: 'Allow', style: 'primary' },
        { id: 'deny', label: 'Deny', style: 'default' }
      ]
    })
    expect(serializedCardByteLength(card)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
    const bodyEl = card.body.elements[0]
    expect(bodyEl?.tag).toBe('markdown')
    expect(String(bodyEl?.content)).toMatch(/…$/)
  })

  it('numbers clipped options with a legend when truncation creates identical button labels', () => {
    const sharedPrefix = 'Deploy release bundle to environment '.repeat(4)
    const card = buildPromptCard({
      promptId: 'prompt_collide',
      kind: 'question',
      title: 'Pick target',
      body: 'Choose deployment target:',
      options: [
        { id: '1', label: `${sharedPrefix}staging-us-west` },
        { id: '2', label: `${sharedPrefix}prod-eu-central` }
      ]
    })
    expect(serializedCardByteLength(card)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
    const buttons = card.body.elements.filter((el) => el.tag === 'button')
    const buttonTexts = buttons.map((btn) =>
      typeof btn.text === 'object' &&
      btn.text !== null &&
      'content' in btn.text &&
      typeof btn.text.content === 'string'
        ? btn.text.content
        : ''
    )
    expect(buttonTexts).toHaveLength(2)
    expect(buttonTexts[0]).toMatch(/^1\. /)
    expect(buttonTexts[1]).toMatch(/^2\. /)
    expect(buttonTexts[0]).not.toBe(buttonTexts[1])
    const bodyEl = card.body.elements[0]
    expect(String(bodyEl?.content)).toContain('staging-us-west')
    expect(String(bodyEl?.content)).toContain('prod-eu-central')
  })

  it('drops the translations, not the buttons, when a card with them is too big', () => {
    const card = buildPromptCard({
      promptId: 'p',
      kind: 'approval',
      title: larkCardText((words) => words.approve),
      body: 'pnpm build',
      options: Array.from({ length: 30 }, (_, index) => ({
        id: `${index}${'x'.repeat(560)}`,
        label: 'Allow',
        own: 'allow' as const
      }))
    })
    expect(serializedCardByteLength(card)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
    expect(JSON.stringify(card)).not.toContain('i18n_content')
    expect(card.body.elements.filter((el) => el.tag === 'button')).toHaveLength(30)
    expect(card.body.elements[0]).toEqual({ tag: 'markdown', content: 'pnpm build' })
  })

  it('sends a card in English when its translations would push the escaped request over 30 KB', () => {
    const card = buildPromptCard({
      promptId: 'p'.repeat(40),
      externalId: 'e'.repeat(56),
      kind: 'approval',
      title: larkCardText((words) => `${words.approve} ${'t'.repeat(235)}`),
      body: '',
      options: Array.from({ length: 12 }, (_, i) => ({
        id: JSON.stringify({ name: 'a'.repeat(210), data: Array(180).fill('b'), i }),
        label: `Pick ${i}`
      }))
    })
    expect(Buffer.byteLength(JSON.stringify({ content: JSON.stringify(card) }))).toBeLessThan(
      30_000
    )
    expect(card.body.elements.filter((el) => el.tag === 'button')).toHaveLength(12)
  })

  it('drops the translations before it cuts the numbered choices', () => {
    const labels = Array.from({ length: 18 }, (_, i) => `${'x'.repeat(920)} choice ${i}`)
    const card = buildPromptCard({
      promptId: 'p'.repeat(40),
      externalId: 'e'.repeat(56),
      kind: 'question',
      title: larkCardText((words) => words.question),
      body: 'Pick',
      options: labels.map((label, i) => ({ id: String(i + 1), label }))
    })
    expect(serializedCardByteLength(card)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
    for (const label of labels) {
      expect(String(card.body.elements[0]?.content)).toContain(label)
    }
  })

  it('cuts choices full of quotes until the escaped request fits, and keeps every button', () => {
    const card = buildPromptCard({
      promptId: 'p'.repeat(40),
      externalId: 'e'.repeat(56),
      kind: 'approval',
      title: larkCardText((words) => `${words.approve} ${'t'.repeat(235)}`),
      body: '',
      options: Array.from({ length: 13 }, (_, i) => ({
        id: String(i).padStart(34, 'o'),
        label: JSON.stringify([...Array<string>(200).fill('ab'), String(i)])
      }))
    })
    expect(Buffer.byteLength(JSON.stringify({ content: JSON.stringify(card) }))).toBeLessThan(
      30_000
    )
    expect(card.body.elements.filter((el) => el.tag === 'button')).toHaveLength(13)
    expect(String(card.body.elements[0]?.content)).toMatch(/^1\. .*…$/s)
  })

  it("translates Orca's own lines and options, never the agent's in the same words", () => {
    const own = JSON.stringify(
      buildPromptCard({
        promptId: 'p',
        kind: 'approval',
        title: 'Review',
        body: '',
        options: [{ id: 'allow', label: 'Allow', own: 'allow' }]
      })
    )
    const theirs = JSON.stringify(
      buildPromptCard({
        promptId: 'p',
        kind: 'question',
        title: 'Question',
        body: '',
        options: [{ id: 'allow', label: 'Allow' }]
      })
    )
    expect(own).toContain('允许')
    expect(theirs).not.toContain('i18n_content')
    expect(JSON.stringify(buildStatusCard({ statusText: 'Working…' }))).not.toContain('处理中')
    expect(
      JSON.stringify(
        buildStatusCard({ statusText: 'Running a command', own: { line: 'Running a command' } })
      )
    ).toContain('正在运行命令')
  })

  it('bounds oversized resolved prompt card titles and quote-heavy text within LARK_CARD_MAX_BYTES', () => {
    const resolved = buildResolvedPromptCard({
      title: `Question ${'H'.repeat(40_000)}`,
      text: '"'.repeat(20_000),
      note: { content: 'Ada' }
    })
    expect(serializedCardByteLength(resolved)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
    expect(resolved.header?.title.content).toMatch(/…$/)
    expect(String(resolved.body.elements[0]?.content)).toMatch(/…$/)
  })

  it('builds a grey note card with config.summary matching the note text for push previews', () => {
    const text = 'No reply was written. Ask again if you still need one.'
    const card = buildNoteCard(text)

    expect(card).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        summary: { content: text }
      },
      body: {
        elements: [{ tag: 'markdown', content: `<font color="grey">${text}</font>` }]
      }
    })
  })

  it('builds compact 1-line settled status cards for done, stopped, and failed turns', () => {
    expect(buildSettledStatusCard({ kind: 'done', tookMs: 134_000 })).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: expect.objectContaining({ content: 'Done · 2m 14s' })
      },
      body: {
        elements: [
          {
            tag: 'div',
            icon: { tag: 'standard_icon', token: 'yes_outlined', color: 'green' },
            text: expect.objectContaining({ tag: 'plain_text', content: 'Done · 2m 14s', lines: 1 })
          }
        ]
      }
    })

    expect(buildSettledStatusCard({ kind: 'stopped', tookMs: 18_000 })).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: expect.objectContaining({ content: 'Stopped · 18s' })
      },
      body: {
        elements: [
          {
            tag: 'div',
            icon: { tag: 'standard_icon', token: 'stop_outlined', color: 'grey' },
            text: expect.objectContaining({ tag: 'plain_text', content: 'Stopped · 18s', lines: 1 })
          }
        ]
      }
    })

    expect(buildSettledStatusCard({ kind: 'failed', tookMs: 41_000 })).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: expect.objectContaining({ content: 'Failed · 41s' })
      },
      body: {
        elements: [
          {
            tag: 'div',
            icon: { tag: 'standard_icon', token: 'warning_outlined', color: 'red' },
            text: expect.objectContaining({ tag: 'plain_text', content: 'Failed · 41s', lines: 1 })
          }
        ]
      }
    })

    expect(buildSettledStatusCard({ kind: 'done' }).config.summary).toMatchObject({
      content: 'Done'
    })
    expect(buildSettledStatusCard({ kind: 'stopped' }).config.summary).toMatchObject({
      content: 'Stopped'
    })
    expect(buildSettledStatusCard({ kind: 'failed' }).config.summary).toMatchObject({
      content: 'Failed'
    })
  })
})
