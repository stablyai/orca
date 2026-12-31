import assert from 'node:assert/strict'

// The room does not scroll, so a card past its limit puts its buttons and the message box out of reach.
const SCREENS = [
  { width: 320, height: 568 },
  { width: 320, height: 844 },
  { width: 390, height: 664 },
  { width: 390, height: 844 }
]
const KEYBOARDS = [
  { width: 320, height: 568, keyboardInset: 253 },
  { width: 390, height: 844, keyboardInset: 336 }
]
const LONG_COMMAND =
  `release-tool publish ${'--include=packages/example-module '.repeat(60)}`.slice(0, 1800)
const STEPS = Array.from(
  { length: 30 },
  (_, index) => `${index + 1}. Check example part ${index + 1}.`
)
const pending = { state: 'pending', selectedOptionId: null, resolvedBy: null }
const plan = (text) => ({
  kind: 'approval',
  title: 'Approve this plan?',
  detail: null,
  subject: { kind: 'plan', text },
  options: [
    { id: 'approve', label: 'Approve plan', intent: 'allow_once' },
    { id: 'keep', label: 'Keep planning', intent: 'reject_once' }
  ],
  resolution: pending
})
const command = {
  kind: 'approval',
  title: 'Allow Bash?',
  toolName: 'Bash',
  detail: LONG_COMMAND,
  options: [
    { id: 'allow', label: 'Allow', intent: 'allow_once' },
    { id: 'allowForSession', label: 'Allow for this session', intent: 'allow_always' },
    { id: 'deny', label: 'Deny', intent: 'reject_once' }
  ],
  resolution: pending
}
const question = {
  kind: 'question',
  question: 'Which example channel gets the summary?',
  options: [],
  questions: [
    {
      id: 'channel',
      question: 'Which example channel gets the summary?',
      multiSelect: false,
      options: [
        { id: 'one', label: 'Example one' },
        { id: 'two', label: 'Example two' }
      ],
      freeTextQuestionId: 'channel'
    }
  ],
  resolution: pending
}
const APPROVALS = [
  { name: 'short plan', body: plan('1. Build it.'), buttons: ['Approve plan', 'Keep planning'] },
  {
    name: '30-step plan',
    body: plan(`${STEPS.join('\n')}\n\n\`\`\`sh\n${LONG_COMMAND}\n\`\`\``),
    buttons: ['Approve plan', 'Keep planning'],
    long: true
  },
  { name: 'long command', body: command, buttons: ['Allow', 'Deny'], expands: true, long: true }
]

const card = (page) => page.getByTestId('native-chat-approval-card')
const dock = (page) => page.getByTestId('group-approval-dock')
const nameLine = (page) => page.getByRole('button', { name: 'Pending requests' })
const button = (page, name) => page.getByRole('button', { name, exact: true }).first()

function twoFrames(page) {
  return page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  )
}

async function showPrompt(ctx, body) {
  const chat = ctx.subscriptions.get('agentSession.subscribe')
  const sequence = (ctx.promptCount = (ctx.promptCount ?? 0) + 1)
  const itemId = `prompt-${sequence}`
  const cursor = { epoch: 'mock-epoch', sequence }
  await ctx.post({
    type: 'event',
    id: chat.id,
    seq: chat.nextSeq(),
    payload: {
      ...chat.lastPayload,
      page: {
        ...chat.lastPayload.page,
        items: [
          {
            itemId,
            revision: 1,
            body,
            sequence,
            observedAt: sequence,
            turnScope: { kind: 'thread' }
          }
        ],
        actionablePromptIds: [itemId],
        window: { oldest: cursor, newest: cursor, nextCursor: cursor }
      }
    }
  })
  // The card eases open, and takes no tap until it has, which a slow machine reaches late.
  await ctx.page.waitForTimeout(450)
  await ctx.page.waitForFunction(() => {
    const control = document.querySelector(
      '[data-testid="group-approval-dock"] :is(button, [role="button"], [role="radio"])'
    )
    return control === null || getComputedStyle(control).pointerEvents !== 'none'
  })
}

/** As a phone's text zoom does: every text in the room grows, the boxes do not. */
async function enlargeText(page) {
  await dock(page).evaluate((node) => {
    const texts = [...node.parentElement.querySelectorAll('*')].filter(
      (node) =>
        node instanceof HTMLElement &&
        [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE)
    )
    const sizes = texts.map((node) => {
      const { fontSize, lineHeight } = getComputedStyle(node)
      return [Number.parseFloat(fontSize), Number.parseFloat(lineHeight)]
    })
    texts.forEach((node, index) => {
      if (!node.dataset.enlarged) {
        node.dataset.enlarged = 'true'
        node.style.fontSize = `${sizes[index][0] * 1.5}px`
        node.style.lineHeight = `${sizes[index][1] * 1.5}px`
      }
    })
  })
  await twoFrames(page)
}

/** The part of an element inside its clipping boxes and the free screen, and whether a tap lands on it. */
function reach(locator, keyboardInset = 0) {
  return locator.evaluate((node, keyboard) => {
    const box = node.getBoundingClientRect()
    let { top, bottom } = box
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowY !== 'visible') {
        const clip = parent.getBoundingClientRect()
        top = Math.max(top, clip.top)
        bottom = Math.min(bottom, clip.bottom)
      }
    }
    bottom = Math.min(bottom, innerHeight - keyboard)
    const hit =
      bottom > top && document.elementFromPoint(box.left + box.width / 2, (top + bottom) / 2)
    return { height: box.height, seen: Math.max(0, bottom - top), hit: node.contains(hit || null) }
  }, keyboardInset)
}

async function assertWhole(locator, label, keyboardInset) {
  const { height, seen, hit } = await reach(locator, keyboardInset)
  assert.ok(
    hit && seen >= height - 1,
    `${label}: ${seen} of ${height}px in reach, tap lands: ${hit}`
  )
}

async function assertLimit(page, label, share) {
  const { height, room } = await dock(page).evaluate((node) => ({
    height: node.getBoundingClientRect().height,
    room: node.parentElement.getBoundingClientRect().height
  }))
  assert.ok(height <= room * share + 1, `${label}: card area ${height}px of ${room}px`)
}

async function readScroll(page) {
  await twoFrames(page)
  return card(page).evaluate((node) => {
    const frame = node.firstElementChild
    const [scroll, ...fades] = frame.children
    const area = frame.getBoundingClientRect()
    const surface = getComputedStyle(node).backgroundColor
    const colors = fades.flatMap((fade) =>
      [...fade.querySelectorAll('stop')].map((stop) => getComputedStyle(stop).stopColor)
    )
    return {
      edges: fades
        .map((fade) => (fade.getBoundingClientRect().top - area.top < 1 ? 'top' : 'bottom'))
        .join('+'),
      surfaceOnly: colors.every((color) => color === surface),
      colors: [surface, ...colors],
      overflows: scroll.scrollHeight - scroll.clientHeight > 1,
      barWidth: scroll.offsetWidth - scroll.clientWidth
    }
  })
}

async function assertEdges(page, label, edges) {
  // A small screen with large text can overflow even with a folded command.
  const expectedEdges = ({ overflows }) => edges ?? (overflows ? 'bottom' : '')
  let read = await readScroll(page)
  // The web scroll view reports a scroll soon after another one only once scrolling stops.
  const deadline = Date.now() + 2_000
  while (read.edges !== expectedEdges(read) && Date.now() < deadline) {
    read = await readScroll(page)
  }
  assert.equal(read.edges, expectedEdges(read), `${label}: faded edges`)
  assert.ok(read.surfaceOnly, `${label}: fade colors ${read.colors.join(' ')}`)
  assert.ok(read.barWidth <= 12, `${label}: ${read.barWidth}px scroll bar`)
}

const scrollCard = (page, to) =>
  card(page).evaluate((node, share) => {
    const scroll = node.firstElementChild.firstElementChild
    scroll.scrollTop = (scroll.scrollHeight - scroll.clientHeight) * share
  }, to)

async function pressOnce(ctx, name, method) {
  const sent = []
  const note = (params) => sent.push(params)
  ctx.calls.on(method, note)
  // An answer counts once its button has lain in sight for 400 ms: a trial click waits until it does.
  await button(ctx.page, name).click({ trial: true })
  await ctx.page.waitForTimeout(500)
  await button(ctx.page, name).dblclick()
  await ctx.settle(100)
  ctx.calls.off(method, note)
  assert.equal(sent.length, 1, `${name}: sent ${sent.length} answers`)
  return sent[0]
}

async function checkApproval(ctx, { name, body, buttons, long, expands }, large) {
  const { page } = ctx
  const size = page.viewportSize()
  const label = `${name}, ${size.width}x${size.height}${large ? ', large text' : ''}`
  for (const [index, choice] of buttons.entries()) {
    await showPrompt(ctx, body)
    await card(page).waitFor()
    if (large) {
      await enlargeText(page)
    }
    if (expands) {
      await assertEdges(page, `${label}, folded`, large ? null : '')
      await page.getByTestId('approval-command-toggle').click()
    }
    await assertLimit(page, label, 0.6)
    await assertWhole(nameLine(page), `${label}, name line`)
    await assertWhole(page.getByTestId('native-chat-composer'), `${label}, message box`)
    for (const shown of buttons) {
      await assertWhole(button(page, shown), `${label}, ${shown}`)
    }
    if (index === 0) {
      // Tapping Show all can scroll the card to reach it.
      await scrollCard(page, 0)
      await assertEdges(page, `${label}, top`, long ? 'bottom' : '')
      if (long) {
        await scrollCard(page, 0.5)
        await assertEdges(page, `${label}, middle`, 'top+bottom')
        await scrollCard(page, 1)
        await assertEdges(page, `${label}, end`, 'top')
      }
      if (expands) {
        await page.getByTestId('approval-command-toggle').click()
        if (large) {
          await scrollCard(page, 0)
        }
        await assertEdges(page, `${label}, folded again`, large ? null : '')
      }
    }
    const { optionId } = await pressOnce(ctx, choice, 'agentSession.respondToApproval')
    assert.equal(optionId, body.options.find((option) => option.label === choice).id)
  }
}

async function checkKeyboard(ctx, { keyboardInset, ...size }) {
  const { page } = ctx
  const label = `${size.width}x${size.height}, keyboard up`
  await page.setViewportSize(size)
  await page.getByTestId('native-chat-composer').getByRole('textbox').click()
  await ctx.post({ ...ctx.init, keyboardInset })
  await showPrompt(ctx, APPROVALS[1].body)
  await page.getByRole('button', { name: /^Expand: / }).click()
  await card(page).waitFor()
  // Sooner, a press where the folded line was counts as the second half of the tap that opened it.
  await twoFrames(page)
  await page.waitForTimeout(400)
  await assertLimit(page, `${label}, plan`, 0.6)
  await assertWhole(
    page.getByTestId('native-chat-composer'),
    `${label}, message box`,
    keyboardInset
  )
  for (const choice of APPROVALS[1].buttons) {
    await button(page, choice).scrollIntoViewIfNeeded()
    await assertWhole(button(page, choice), `${label}, ${choice}`, keyboardInset)
  }
  await pressOnce(ctx, 'Keep planning', 'agentSession.respondToApproval')

  await ctx.post(ctx.init)
  await showPrompt(ctx, question)
  await page.getByRole('radio', { name: 'Other…' }).click()
  // A phone's keyboard rises after the card has laid out the field it opens for.
  await ctx.settle(200)
  await ctx.post({ ...ctx.init, keyboardInset })
  const field = page.getByPlaceholder('Type your answer')
  await ctx.settle(200)
  await page.keyboard.type('The example channel')
  await twoFrames(page)
  const { height, seen, hit } = await reach(field, keyboardInset)
  // The smallest screen trims a few pixels of the field's own padding.
  assert.ok(
    hit && seen >= height - 5,
    `${label}: ${seen} of ${height}px of the answer field in reach`
  )
  await assertWhole(button(page, 'Send'), `${label}, Send`, keyboardInset)
  await assertWhole(
    page.getByTestId('native-chat-composer'),
    `${label}, message box under a question`,
    keyboardInset
  )
  const { answers } = await pressOnce(ctx, 'Send', 'agentSession.respondToQuestion')
  assert.equal(answers[0].other, 'The example channel')
  await ctx.post(ctx.init)
}

/** Sideways, the keyboard leaves no room for a card over the message box, so it folds to one line. */
async function checkFold(ctx) {
  const { page } = ctx
  const box = page.getByTestId('native-chat-composer').getByRole('textbox')
  const strip = page.getByRole('button', { name: /^Expand: Example release/ })
  const keyboard = (keyboardInset) => ctx.post({ ...ctx.init, keyboardInset })
  const assertFolded = async (label) => {
    await strip.waitFor()
    assert.equal(await nameLine(page).count(), 0, `${label}: name line beside the folded line`)
  }
  const assertCard = async (label) => {
    await nameLine(page).waitFor()
    assert.equal(await strip.count(), 0, `${label}: still folded`)
  }

  await page.setViewportSize({ width: 874, height: 402 })
  await showPrompt(ctx, question)
  await page.getByRole('radio', { name: 'Other…' }).click()
  const field = page.getByPlaceholder('Type your answer')
  await field.fill('The example channel')
  await keyboard(206)
  await ctx.settle(200)
  await assertCard('typing in the card')

  await ctx.post(ctx.init)
  await box.click()
  await page.keyboard.type('Hold on')
  await ctx.settle(200)
  await assertCard('no keyboard on screen')
  await keyboard(206)
  await assertFolded('typing a message')
  await strip.click()
  await assertCard('opened')
  assert.equal(await field.inputValue(), 'The example channel')
  assert.equal((await box.innerText()).trim(), 'Hold on')
  assert.ok(
    !(await box.evaluate((node) => node.contains(document.activeElement))),
    'opening the card keeps the keyboard up'
  )

  await ctx.post(ctx.init)
  await box.click()
  await keyboard(206)
  await assertFolded('typing again')
  await showPrompt(ctx, command)
  await assertFolded('a request that arrives while typing')
  await strip.click()
  await card(page).waitFor()

  await ctx.post(ctx.init)
  await page.setViewportSize({ width: 320, height: 568 })
  await box.click()
  await keyboard(253)
  await ctx.settle(200)
  await assertCard('upright')
  const line = await nameLine(page).evaluate((node) => {
    const [name, status] = node.children
    const [lineBox, statusBox] = [node, status].map((part) => part.getBoundingClientRect())
    return {
      status: status.textContent.trim(),
      nameCut: name.scrollWidth > name.clientWidth,
      statusWhole: statusBox.right <= lineBox.right && status.scrollWidth <= status.clientWidth,
      oneLine: Math.abs(statusBox.height - name.getBoundingClientRect().height) < 1
    }
  })
  assert.deepEqual(line, {
    status: '· Needs you',
    nameCut: true,
    statusWhole: true,
    oneLine: true
  })
  await ctx.post(ctx.init)
}

const groupRoomScenario = (id, colorScheme, check) => ({
  id: `group-room-${id}`,
  routes: ['/h/[hostId]/group/[groupId]'],
  initialRoute: { pathname: '/h/mock-host/group/release-room' },
  mockOptions: { groupRoom: true },
  allowedUnknownMethods: [
    'agentSession.commands',
    'agentSession.modelCatalog',
    'agentSession.options',
    'orchestration.workerDockRead'
  ],
  async run(ctx) {
    const { page } = ctx
    ctx.init = { ...ctx.init, ...(colorScheme === 'light' ? { colorScheme } : {}) }
    await ctx.post(ctx.init)
    await page.getByText('Plan the release, please.').waitFor()
    await ctx.settle()
    await check(ctx)
  }
})

const approvalScenario = (colorScheme, width) =>
  groupRoomScenario(`approval-${colorScheme}-${width}`, colorScheme, async (ctx) => {
    for (const size of SCREENS.filter((screen) => screen.width === width)) {
      await ctx.page.setViewportSize(size)
      for (const large of [false, true]) {
        for (const approval of APPROVALS) {
          await checkApproval(ctx, approval, large)
        }
      }
    }
    for (const keyboard of KEYBOARDS.filter((screen) => screen.width === width)) {
      await checkKeyboard(ctx, keyboard)
    }
  })

export const GROUP_ROOM_SCENARIOS = [
  ...['dark', 'light'].flatMap((colorScheme) =>
    [320, 390].map((width) => approvalScenario(colorScheme, width))
  ),
  groupRoomScenario('sideways', 'dark', checkFold)
]
