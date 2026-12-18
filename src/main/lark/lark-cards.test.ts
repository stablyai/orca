import { describe, expect, it } from 'vitest'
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
import {
  buildLarkTurnSteps,
  countLarkTurnSteps,
  describeLarkTurnStepCount,
  doneLarkTurnStepFields,
  recordLarkTurnActivity,
  type LarkTurnActivityState
} from './lark-turn-progress'

describe('Lark Card JSON 2.0 builder', () => {
  it('builds a compact start status card with summary, inline tiny Stop, and no Steps panel', () => {
    const stopValue = { action: 'stop', externalId: 'cli_1:oc_1' }
    const card = buildStatusCard({
      statusText: 'Thinking…',
      canStop: true,
      stopValue
    })

    expect(card).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: { content: 'Thinking…' }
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
                    text: { tag: 'plain_text', content: 'Thinking…', lines: 1 }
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
                    text: { tag: 'plain_text', content: 'Stop' },
                    behaviors: [{ type: 'callback', value: stopValue }]
                  }
                ]
              }
            ]
          }
        ]
      }
    })
    expect(JSON.stringify(card)).not.toContain('element_id')
  })

  it('builds a mid-turn status card with expanded Steps panel, current summary, and unchanged Stop callback', () => {
    const stopValue = { action: 'stop', externalId: 'cli_1:oc_1' }
    const card = buildStatusCard({
      statusText: 'Running a command',
      steps: [
        { title: 'Reading files', status: 'completed' },
        { title: 'Searching files', status: 'completed' },
        { title: 'Running a command', status: 'in_progress' },
        { title: 'Summarize root cause', status: 'pending' }
      ],
      canStop: true,
      stopValue
    })

    expect(card.config).toEqual({
      wide_screen_mode: true,
      update_multi: true,
      width_mode: 'compact',
      summary: { content: 'Running a command' }
    })
    expect(card.body.elements).toEqual([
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
                icon: { tag: 'standard_icon', token: 'code_outlined', color: 'blue' },
                text: { tag: 'plain_text', content: 'Running a command', lines: 1 }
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
                text: { tag: 'plain_text', content: 'Stop' },
                behaviors: [{ type: 'callback', value: stopValue }]
              }
            ]
          }
        ]
      },
      {
        tag: 'collapsible_panel',
        expanded: true,
        background_color: 'grey',
        padding: '6px 10px',
        border: { color: 'grey', corner_radius: '6px' },
        header: {
          title: { tag: 'plain_text', content: 'Steps (4)' },
          icon: {
            tag: 'standard_icon',
            token: 'down-small-ccm_outlined',
            color: 'grey',
            size: '14px 14px'
          },
          icon_position: 'right',
          icon_expanded_angle: -180
        },
        elements: [
          {
            tag: 'markdown',
            content:
              '✓ Reading files\n✓ Searching files\n• **Running a command**\n○ Summarize root cause'
          }
        ]
      }
    ])
    expect(JSON.stringify(card)).not.toContain('element_id')
  })

  it('builds a done answer card with folded work summary panel, answer preview summary, and grey footer', () => {
    const markdown =
      'The nightly export timed out after **120 s** because the query scans all historical rows.\n\n- **Cause:** Missing date filter.'
    const card = buildAnswerCard({
      markdown,
      footerText: 'Scout',
      workSummary: {
        tookMs: 18_000,
        steps: [
          { title: 'Reading files', status: 'completed' },
          { title: 'Searching files', status: 'completed' },
          { title: 'Running a command', status: 'completed' }
        ]
      }
    })

    expect(card.schema).toBe('2.0')
    expect(card.config).toEqual({
      wide_screen_mode: true,
      update_multi: true,
      summary: {
        content:
          'The nightly export timed out after 120 s because the query scans all historical rows. Cause: Missing date filter.'
      }
    })
    expect(card.body.elements).toEqual([
      {
        tag: 'collapsible_panel',
        expanded: false,
        background_color: 'grey',
        padding: '6px 10px',
        border: { color: 'grey', corner_radius: '6px' },
        header: {
          title: { tag: 'plain_text', content: 'Worked for 18s · 3 steps' },
          icon: {
            tag: 'standard_icon',
            token: 'down-small-ccm_outlined',
            color: 'grey',
            size: '14px 14px'
          },
          icon_position: 'right',
          icon_expanded_angle: -180
        },
        elements: [
          {
            tag: 'markdown',
            content: '✓ Reading files\n✓ Searching files\n✓ Running a command'
          }
        ]
      },
      { tag: 'markdown', content: markdown },
      { tag: 'markdown', content: '<font color="grey">Scout</font>' }
    ])
  })

  it('omits the folded summary panel on done answer cards when 0 steps ran', () => {
    const card = buildAnswerCard({
      markdown: 'All checks passed.',
      footerText: 'Scout · Took 2s',
      workSummary: { tookMs: 2_000, steps: [] }
    })

    expect(card.config.summary).toEqual({ content: 'All checks passed.' })
    expect(card.body.elements).toEqual([
      { tag: 'markdown', content: 'All checks passed.' },
      { tag: 'markdown', content: '<font color="grey">Scout · Took 2s</font>' }
    ])
  })

  it('deduplicates repeated activity phases and replaces plan step snapshots across patches', () => {
    const state: LarkTurnActivityState = {}
    recordLarkTurnActivity(state, { text: 'Reading files' })
    recordLarkTurnActivity(state, {
      text: 'Searching files',
      steps: [
        { title: 'Inspect billing query', status: 'in_progress' },
        { title: 'Summarize root cause', status: 'pending' }
      ]
    })
    const plan = [
      { title: 'Inspect billing query', status: 'completed' as const },
      { title: 'Summarize root cause', status: 'in_progress' as const }
    ]
    recordLarkTurnActivity(state, { text: 'Reading files', steps: plan })
    recordLarkTurnActivity(state, { text: 'Running a command', steps: plan })
    recordLarkTurnActivity(state, { text: 'Running a command', steps: plan })

    expect(buildLarkTurnSteps(state, { done: false })).toEqual([
      { title: 'Searching files', status: 'completed' },
      { title: 'Reading files', status: 'completed' },
      { title: 'Running a command', status: 'in_progress' },
      { title: 'Inspect billing query', status: 'completed' },
      { title: 'Summarize root cause', status: 'in_progress' }
    ])
    expect(buildLarkTurnSteps(state, { done: true })).toEqual([
      { title: 'Searching files', status: 'completed' },
      { title: 'Reading files', status: 'completed' },
      { title: 'Running a command', status: 'completed' },
      { title: 'Inspect billing query', status: 'completed' },
      { title: 'Summarize root cause', status: 'completed' }
    ])
  })

  it('keeps the newest 20 steps with the latest marked in progress and counts total steps separately', () => {
    const state: LarkTurnActivityState = {}
    for (let i = 0; i < 30; i += 1) {
      recordLarkTurnActivity(state, { text: `Reading file-${i}.ts` })
    }

    const liveSteps = buildLarkTurnSteps(state, { done: false })
    const totalSteps = countLarkTurnSteps(state, liveSteps)
    expect(liveSteps).toHaveLength(20)
    expect(liveSteps[0]).toEqual({ title: 'Reading file-10.ts', status: 'completed' })
    expect(liveSteps.at(-1)).toEqual({ title: 'Reading file-29.ts', status: 'in_progress' })
    expect(totalSteps).toBe(30)

    const midCard = buildStatusCard({
      statusText: 'Reading file-29.ts',
      steps: liveSteps,
      totalSteps,
      canStop: true,
      stopValue: { action: 'stop', externalId: 'cli_1:oc_1' }
    })
    expect(midCard.body.elements[1]).toEqual(
      expect.objectContaining({
        tag: 'collapsible_panel',
        expanded: true,
        header: expect.objectContaining({ title: { tag: 'plain_text', content: 'Steps (30)' } })
      })
    )

    const doneSteps = buildLarkTurnSteps(state, { done: true })
    const doneCard = buildAnswerCard({
      markdown: 'All 30 files inspected.',
      footerText: 'Scout',
      workSummary: {
        steps: doneSteps,
        totalSteps: countLarkTurnSteps(state, doneSteps),
        tookMs: 300_000
      }
    })
    expect(doneCard.body.elements[0]).toEqual(
      expect.objectContaining({
        tag: 'collapsible_panel',
        expanded: false,
        header: expect.objectContaining({
          title: { tag: 'plain_text', content: 'Worked for 5m 0s · 30 steps' }
        })
      })
    )
  })

  it('sends an ~18 KB answer inline without the folded summary instead of falling back to reply.md', () => {
    const markdown = 'a'.repeat(18 * 1024)
    const steps = Array.from({ length: 40 }, (_, i) => ({
      title: `检查步骤 ${i} ${'汉'.repeat(80)}`,
      status: 'completed' as const
    }))
    const withSummary = buildAnswerCard({
      markdown,
      footerText: 'Scout',
      workSummary: { steps, totalSteps: 40, tookMs: 42_000 }
    })
    expect(serializedCardByteLength(withSummary)).toBeGreaterThan(LARK_CARD_MAX_BYTES)

    const delivery = prepareAnswerDelivery({
      markdown,
      footerText: 'Scout',
      workSummary: { steps, totalSteps: 40, tookMs: 42_000 }
    })
    expect(delivery.mode).toBe('card')
    if (delivery.mode === 'card') {
      expect(serializedCardByteLength(delivery.card)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)
      expect(delivery.card.body.elements).toEqual([
        { tag: 'markdown', content: markdown },
        { tag: 'markdown', content: '<font color="grey">Scout</font>' }
      ])
    }
  })

  it('clamps top-row status text to one line, escapes markdown in step titles, and cuts step titles at 120 characters', () => {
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
                text: expect.objectContaining({ tag: 'plain_text', lines: 1 })
              })
            ]
          })
        ])
      })
    )
    expect(card.body.elements[1]).toEqual(
      expect.objectContaining({
        tag: 'collapsible_panel',
        elements: [
          {
            tag: 'markdown',
            content: [
              '• **Fix \\*\\*bold\\*\\* \\[x\\]\\(http://e.com\\) \\`code\\` \\_em\\_ \\~del\\~ &lt;at id=all&gt;**',
              `✓ ${chinese100}`,
              `○ ${'文'.repeat(119)}…`
            ].join('\n')
          }
        ]
      })
    )
  })

  it('handles worst-case 32 KB adversarial preview inputs in linear time and strips table pipes', () => {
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
      const startedAt = performance.now()
      const card = buildAnswerCard({ markdown: input, footerText: 'Scout' })
      expect(performance.now() - startedAt).toBeLessThan(20)
      expect(card.config.summary?.content.length).toBeGreaterThan(0)
    }

    const blankLinesCard = buildAnswerCard({
      markdown: `a\n${' \n'.repeat(1021)}x`,
      footerText: 'Scout'
    })
    expect(blankLinesCard.config.summary?.content).toBe('a x')

    const tableMarkdown = [
      '| Service | Status | Latency |',
      '| --- | :---: | ---: |',
      '| Billing | OK | 42 ms |'
    ].join('\n')
    const tableCard = buildAnswerCard({ markdown: tableMarkdown, footerText: 'Scout' })
    expect(tableCard.config.summary?.content).toBe('Service Status Latency Billing OK 42 ms')
    expect(tableCard.config.summary?.content).not.toContain('|')
    expect(tableCard.config.summary?.content).not.toContain('---')
  })

  it('bounds memory and stays fast under worst-case 32 KB answers, 120-char step titles, and 600+ steps', () => {
    const state: LarkTurnActivityState = {}
    const plan = Array.from({ length: 25 }, (_, i) => ({
      title: `Plan step ${i} ${'汉'.repeat(110)}`,
      status: i === 0 ? ('in_progress' as const) : ('pending' as const)
    }))
    const startedRecord = performance.now()
    for (let i = 0; i < 600; i += 1) {
      recordLarkTurnActivity(state, {
        text: `Running step ${i} ${'*_~`[x](u)<at>'.repeat(10)}`,
        steps: plan
      })
    }
    expect(performance.now() - startedRecord).toBeLessThan(20)
    expect(state.activityPhases).toHaveLength(20)
    expect(state.planSteps).toHaveLength(20)
    expect(state.seenActivityHashes?.size).toBe(600)

    const liveSteps = buildLarkTurnSteps(state, { done: false })
    const totalSteps = countLarkTurnSteps(state, liveSteps)
    expect(totalSteps).toBe(620)

    const startedStatus = performance.now()
    const statusCard = buildStatusCard({
      statusText: state.currentActivity!,
      steps: liveSteps,
      totalSteps,
      canStop: true,
      stopValue: { action: 'stop', externalId: 'cli_1:oc_1' }
    })
    expect(performance.now() - startedStatus).toBeLessThan(20)
    expect(serializedCardByteLength(statusCard)).toBeLessThanOrEqual(LARK_CARD_MAX_BYTES)

    const startedDelivery = performance.now()
    const delivery = prepareAnswerDelivery({
      markdown: `a\n${' \n'.repeat(1021)}${'x'.repeat(30_000)}`,
      footerText: 'Scout',
      workSummary: { steps: buildLarkTurnSteps(state, { done: true }), totalSteps, tookMs: 90_000 }
    })
    expect(performance.now() - startedDelivery).toBeLessThan(20)
    expect(delivery.mode).toBe('file_upload')
    if (delivery.mode === 'file_upload') {
      expect(serializedCardByteLength(delivery.summaryCard)).toBeLessThanOrEqual(
        LARK_CARD_MAX_BYTES
      )
    }
  })

  it('clears saved plan steps when an activity event omits steps', () => {
    const state: LarkTurnActivityState = {}
    recordLarkTurnActivity(state, {
      text: 'Updating the plan',
      steps: [
        { title: 'Check logs', status: 'completed' },
        { title: 'Patch query', status: 'pending' }
      ]
    })
    expect(buildLarkTurnSteps(state, { done: false })).toHaveLength(3)

    recordLarkTurnActivity(state, { text: 'Running a command' })
    expect(buildLarkTurnSteps(state, { done: false })).toEqual([
      { title: 'Updating the plan', status: 'completed' },
      { title: 'Running a command', status: 'in_progress' }
    ])
  })

  it('does not double-count evicted activity titles when repeated or matched by a plan step', () => {
    const state: LarkTurnActivityState = {}
    for (let i = 0; i < 21; i += 1) {
      recordLarkTurnActivity(state, { text: `Reading file-${i}.ts` })
    }
    expect(countLarkTurnSteps(state, buildLarkTurnSteps(state, { done: false }))).toBe(21)

    // Re-entering an evicted title must keep the total at 21, not increment to 22.
    recordLarkTurnActivity(state, { text: 'Reading file-0.ts' })
    expect(countLarkTurnSteps(state, buildLarkTurnSteps(state, { done: false }))).toBe(21)

    // A plan step matching another evicted title (file-1) must also not inflate the total.
    recordLarkTurnActivity(state, {
      text: 'Reading file-0.ts',
      steps: [
        { title: 'Reading file-1.ts', status: 'pending' },
        { title: 'Summarize root cause', status: 'in_progress' }
      ]
    })
    expect(countLarkTurnSteps(state, buildLarkTurnSteps(state, { done: false }))).toBe(22)

    // Repeat-after-eviction past 520 distinct titles stays exact (521, never 522) and caps at 2000+ beyond the hash bound.
    const largeState: LarkTurnActivityState = {}
    for (let i = 0; i <= 520; i += 1) {
      recordLarkTurnActivity(largeState, { text: `Reading file-${i}.ts` })
    }
    recordLarkTurnActivity(largeState, {
      text: 'Reading file-500.ts',
      steps: [{ title: 'Reading file-500.ts', status: 'pending' }]
    })
    expect(
      describeLarkTurnStepCount(largeState, buildLarkTurnSteps(largeState, { done: false }))
    ).toEqual({
      totalSteps: 521,
      capped: false
    })
    expect(doneLarkTurnStepFields(largeState).stepCount).toBe(521)

    for (let i = 521; i <= 2_050; i += 1) {
      recordLarkTurnActivity(largeState, { text: `Reading file-${i}.ts` })
    }
    recordLarkTurnActivity(largeState, {
      text: 'Reading file-0.ts',
      steps: [{ title: 'Reading file-10.ts', status: 'pending' }]
    })
    expect(largeState.seenActivityHashes?.size).toBe(2_000)
    const saturated = describeLarkTurnStepCount(
      largeState,
      buildLarkTurnSteps(largeState, { done: false })
    )
    expect(saturated).toEqual({ totalSteps: 2_000, capped: true })
    expect(
      buildStatusCard({
        statusText: 'Reading file-0.ts',
        steps: buildLarkTurnSteps(largeState, { done: false }),
        totalSteps: saturated.totalSteps,
        totalStepsCapped: saturated.capped,
        canStop: true,
        stopValue: { action: 'stop', externalId: 'cli_1:oc_1' }
      }).body.elements[1]
    ).toEqual(
      expect.objectContaining({
        header: expect.objectContaining({ title: { tag: 'plain_text', content: 'Steps (2000+)' } })
      })
    )
    expect(
      buildAnswerCard({
        markdown: 'Done.',
        footerText: 'Scout',
        workSummary: {
          steps: buildLarkTurnSteps(largeState, { done: true }),
          totalSteps: saturated.totalSteps,
          totalStepsCapped: saturated.capped,
          tookMs: 6_000_000
        }
      }).body.elements[0]
    ).toEqual(
      expect.objectContaining({
        header: expect.objectContaining({
          title: { tag: 'plain_text', content: 'Worked for 1h 40m 0s · 2000+ steps' }
        })
      })
    )
  })

  it('preserves plan step status when a plan task title matches an activity line', () => {
    const state: LarkTurnActivityState = {}
    recordLarkTurnActivity(state, {
      text: 'Updating the plan',
      steps: [
        { title: 'Updating the plan', status: 'pending' },
        { title: 'Run verification', status: 'in_progress' }
      ]
    })

    expect(buildLarkTurnSteps(state, { done: false })).toEqual([
      { title: 'Updating the plan', status: 'pending' },
      { title: 'Run verification', status: 'in_progress' }
    ])
    expect(buildLarkTurnSteps(state, { done: true })).toEqual([
      { title: 'Updating the plan', status: 'pending' },
      { title: 'Run verification', status: 'completed' }
    ])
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
      ],
      footerText: 'Scout'
    })
    expect(prompt.schema).toBe('2.0')
    expect(prompt.header?.template).toBe('orange')
    const buttons = prompt.body.elements.filter((el) => el.tag === 'button')
    expect(buttons).toHaveLength(2)

    const resolved = buildResolvedPromptCard({
      title: 'Run shell command?',
      resolutionText: 'Answered by Ada: Allow',
      footerText: 'Scout'
    })
    expect(resolved.body.elements.filter((el) => el.tag === 'button')).toHaveLength(0)
    expect(resolved.header?.template).toBe('grey')
  })

  it('keeps short answers inline and switches answers >24 KB to reply.md file upload with bounded summary card', () => {
    const shortDelivery = prepareAnswerDelivery({
      markdown: 'All checks passed.',
      footerText: 'Scout · Took 4s'
    })
    expect(shortDelivery.mode).toBe('card')

    const longMarkdown = '飞书回复内容 — '.repeat(3_500)
    expect(Buffer.byteLength(longMarkdown, 'utf-8')).toBeGreaterThan(LARK_CARD_MAX_BYTES)

    const longDelivery = prepareAnswerDelivery({
      markdown: longMarkdown,
      footerText: 'Scout · Took 14s'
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

  it('drops an oversized footer so the summary card stays within the limit', () => {
    const delivery = prepareAnswerDelivery({
      markdown: 'ok'.repeat(20_000),
      footerText: 'x'.repeat(LARK_CARD_MAX_BYTES)
    })
    expect(delivery.mode).toBe('file_upload')
    if (delivery.mode === 'file_upload') {
      expect(serializedCardByteLength(delivery.summaryCard)).toBeLessThanOrEqual(
        LARK_CARD_MAX_BYTES
      )
    }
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
      ],
      footerText: 'Scout'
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

  it('bounds oversized resolved prompt card titles and quote-heavy actor names within LARK_CARD_MAX_BYTES', () => {
    const resolved = buildResolvedPromptCard({
      title: `Question ${'H'.repeat(40_000)}`,
      resolutionText: `Answered by ${'"'.repeat(20_000)}: **Yes**`,
      footerText: 'F'.repeat(1_000)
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

  it('builds compact settled status cards for done, failed, and stopped turns with or without steps', () => {
    const doneWithSteps = buildSettledStatusCard({
      kind: 'done',
      tookMs: 42_000,
      steps: [
        { title: 'Inspecting logs', status: 'completed' },
        { title: 'Running tests', status: 'completed' }
      ],
      totalSteps: 6
    })
    expect(doneWithSteps.config).toEqual({
      wide_screen_mode: true,
      update_multi: true,
      width_mode: 'compact',
      summary: { content: 'Worked for 42s · 6 steps' }
    })
    expect(doneWithSteps.body.elements).toEqual([
      expect.objectContaining({
        tag: 'collapsible_panel',
        expanded: false,
        header: expect.objectContaining({
          title: { tag: 'plain_text', content: 'Worked for 42s · 6 steps' }
        })
      })
    ])

    const doneQuick = buildSettledStatusCard({ kind: 'done', tookMs: 4_000 })
    expect(doneQuick).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: { content: 'Done · 4s' }
      },
      body: {
        elements: [
          {
            tag: 'div',
            icon: { tag: 'standard_icon', token: 'yes_outlined', color: 'green' },
            text: { tag: 'plain_text', content: 'Done · 4s', lines: 1 }
          }
        ]
      }
    })

    const failedWithSteps = buildSettledStatusCard({
      kind: 'failed',
      tookMs: 28_000,
      steps: [{ title: 'Running suite', status: 'completed' }],
      totalSteps: 4
    })
    expect(failedWithSteps.config.summary).toEqual({ content: 'Failed after 28s · 4 steps' })
    expect(failedWithSteps.body.elements).toHaveLength(1)

    const stoppedWithSteps = buildSettledStatusCard({
      kind: 'stopped',
      tookMs: 19_000,
      steps: [{ title: 'Scanning module', status: 'completed' }],
      totalSteps: 3,
      footerText: 'Stopped on Orca. · Harbor'
    })
    expect(stoppedWithSteps.config.summary).toEqual({ content: 'Stopped after 19s · 3 steps' })
    expect(stoppedWithSteps.body.elements).toEqual([
      expect.objectContaining({
        tag: 'collapsible_panel',
        expanded: false,
        header: expect.objectContaining({
          title: { tag: 'plain_text', content: 'Stopped after 19s · 3 steps' }
        })
      }),
      { tag: 'markdown', content: '<font color="grey">Stopped on Orca. · Harbor</font>' }
    ])

    const stoppedQuick = buildSettledStatusCard({
      kind: 'stopped',
      tookMs: 5_000,
      footerText: 'Stopped on Orca. · Harbor'
    })
    expect(stoppedQuick.body.elements).toEqual([
      {
        tag: 'div',
        icon: { tag: 'standard_icon', token: 'stop_outlined', color: 'grey' },
        text: { tag: 'plain_text', content: 'Stopped after 5s', lines: 1 }
      },
      { tag: 'markdown', content: '<font color="grey">Stopped on Orca. · Harbor</font>' }
    ])
  })
})
