import { describe, expect, it } from 'vitest'
import {
  describeAutomationEventTrigger,
  formatAutomationEventTrigger,
  offeredEvents,
  parseAutomationEventTrigger
} from './automation-event-trigger-spec'
import {
  formatAutomationTriggerOptions,
  parseAutomationEventSource
} from './automation-trigger-options'

const WORKFLOW_RUN = 'https://github.com/acme/widgets/actions/runs/9000000001'

describe('--on trigger specs', () => {
  it('reads an event with its filters', () => {
    expect(
      parseAutomationEventTrigger(
        'slack.mentioned in=C2,C1 contains="deploy \\"now\\"" subject=T:C:1'
      )
    ).toMatchObject({
      source: 'slack',
      event: 'mentioned',
      in: ['C1', 'C2'],
      textContains: 'deploy "now"',
      subject: 'T:C:1'
    })
  })

  it('formats a trigger back to the spec it was read from', () => {
    const trigger = parseAutomationEventTrigger('slack.message subject=T:C:1 contains="a b"')
    expect(formatAutomationEventTrigger(trigger)).toBe('slack.message contains="a b" subject=T:C:1')
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(trigger))).toEqual(trigger)
  })

  it('says "1 minute" for a calendar rule one minute before an event', () => {
    const describeBefore = (before: number) =>
      describeAutomationEventTrigger(
        parseAutomationEventTrigger(`calendar.starting_soon before=${before}`)
      )
    expect(describeBefore(1)).toBe('1 minute before an event on the primary calendar starts')
    expect(describeBefore(15)).toBe('15 minutes before an event on the primary calendar starts')
  })

  it('parses and formats webhook filters for a new hook', () => {
    const trigger = parseAutomationEventTrigger(
      'webhook.call where="body.action in opened, reopened" where="headers.X-GitHub-Event = pull_request" where="body.draft !exists" contains="deploy now" pick=body.number,body.title subject-from=body.number subject=4512'
    )
    expect(trigger).toEqual({
      id: '',
      source: 'webhook',
      event: 'call',
      rev: 0,
      where: [
        { path: 'body.action', op: 'in', values: ['opened', 'reopened'] },
        { path: 'headers.X-GitHub-Event', op: '=', values: ['pull_request'] },
        { path: 'body.draft', op: '!exists' }
      ],
      textContains: 'deploy now',
      pick: ['body.number', 'body.title'],
      subjectFrom: 'body.number',
      subject: '4512'
    })
    expect(formatAutomationEventTrigger(trigger)).toBe(
      'webhook.call where="body.action in opened,reopened" where="headers.X-GitHub-Event = pull_request" where="body.draft !exists" contains="deploy now" pick=body.number,body.title subject-from=body.number subject=4512'
    )
    // One value may hold commas; only `in` lists.
    expect(
      parseAutomationEventTrigger('webhook.call where="body.title contains a, b"')
    ).toMatchObject({
      where: [{ path: 'body.title', op: 'contains', values: ['a, b'] }]
    })
  })

  it('keeps one id for the same rule however it is written', () => {
    const a = parseAutomationEventTrigger('slack.message in=C1,C2')
    const b = parseAutomationEventTrigger('  slack.message   in=C2,C1,C2 ')
    expect(a.id).toMatch(/^on-[0-9a-f]{16}$/)
    expect(b.id).toBe(a.id)
    expect(parseAutomationEventTrigger('slack.message in=C1').id).not.toBe(a.id)
  })

  it.each([
    ['', '--on needs an event'],
    ['slack', 'Unknown event "slack"'],
    ['slack.pinged', 'Unknown event "slack.pinged"'],
    ['slack.message in=C1,', 'needs in= to list places'],
    ['slack.mentioned.extra', 'Unknown event'],
    ['slack.mentioned on=mine', 'on=mine is for slack.reaction only'],
    ['slack.reaction on=yours', 'on=mine is for slack.reaction only'],
    ['slack.mentioned from=,', 'needs from= to list people'],
    ['slack.mentioned who=me', 'Unknown filter "who=me"'],
    ['slack.mentioned deploy', 'Unknown filter "deploy"'],
    ['slack.mentioned in=C1 in=C2', 'needs one value for in='],
    ['slack.mentioned contains=', 'needs one value for contains='],
    ['slack.message subject="   "', 'needs one value for subject='],
    ['gmail.new_email from=,', 'needs from= to list addresses or domains'],
    ['gmail.new_email to=,', 'needs to= to list addresses'],
    ['webhook.call in=C0123', 'Unknown filter "in="'],
    ['webhook.call where="body.action ~ x"', 'where= takes "<path> <op> <value>"'],
    ['webhook.call pick=a pick=b', 'needs one value for pick=']
  ])('refuses %j', (spec, message) => {
    expect(() => parseAutomationEventTrigger(spec)).toThrow(message)
  })

  it('keeps a name, link or ref as written, for the host to look up; an id or key in its one spelling', () => {
    expect(parseAutomationEventTrigger('slack.mentioned in=#eng,c0123abcd')).toMatchObject({
      in: ['#eng', 'C0123ABCD']
    })
    expect(
      parseAutomationEventTrigger('github.pr_opened in=Acme/Web subject=Acme/Web#8')
    ).toMatchObject({
      in: ['acme/web'],
      subject: 'acme/web#8'
    })
    expect(
      parseAutomationEventTrigger('linear.issue_created in=linear:org-1:team:t1 subject=ENG-7')
    ).toMatchObject({
      in: ['linear:org-1:team:t1'],
      subject: 'ENG-7'
    })
  })

  it('takes from= people as written and on=mine, keeping the id of a rule without them', () => {
    const plain = parseAutomationEventTrigger('slack.reaction in=C1')
    const narrowed = parseAutomationEventTrigger('slack.reaction in=C1 from=@sam,@dana on=mine')
    expect(narrowed).toMatchObject({ from: ['@dana', '@sam'], onOwnerMessage: true })
    expect(narrowed.id).not.toBe(plain.id)
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(narrowed))).toEqual(narrowed)
    expect(plain.id).toBe(parseAutomationEventTrigger('slack.reaction in=C1').id)
  })

  it('takes except= people beside from=, round-trips, and keeps the id of a rule without it', () => {
    const plain = parseAutomationEventTrigger('linear.issue_moved in=ENG from=@sam')
    const narrowed = parseAutomationEventTrigger(
      'linear.issue_moved in=ENG from=@sam except=@release-service,@ci'
    )
    expect(narrowed).toMatchObject({ from: ['@sam'], exceptFrom: ['@ci', '@release-service'] })
    expect(narrowed.id).not.toBe(plain.id)
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(narrowed))).toEqual(narrowed)
    // Hardcoded pre-except= digest so rules saved before except= stay byte-identical.
    expect(plain.id).toBe('on-7d7dd67766c3c3e0')
    expect(plain).not.toHaveProperty('exceptFrom')
    const spaced = parseAutomationEventTrigger('linear.issue_moved except="Release Service"')
    expect(formatAutomationEventTrigger(spaced)).toBe('linear.issue_moved except="Release Service"')
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(spaced))).toEqual(spaced)
    expect(() => parseAutomationEventTrigger('linear.assigned except=@ci,')).toThrow(
      'needs except= to list people'
    )
    expect(() => parseAutomationEventTrigger('linear.assigned except=me')).toThrow('not me')
  })

  it('takes project= on Linear only, round-trips, and keeps the id of a rule without it', () => {
    const plain = parseAutomationEventTrigger('linear.issue_created in=ENG')
    const scoped = parseAutomationEventTrigger(
      'linear.issue_created in=ENG project="Web App,Billing"'
    )
    expect(scoped).toMatchObject({ project: ['Billing', 'Web App'] })
    expect(scoped.id).not.toBe(plain.id)
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(scoped))).toEqual(scoped)
    // Hardcoded pre-project= digest so rules saved before project= stay byte-identical.
    expect(plain.id).toBe('on-b7c2b857bf23246a')
    expect(plain).not.toHaveProperty('project')
    expect(() => parseAutomationEventTrigger('github.issue_opened project=Web')).toThrow(
      'project= is for Linear events only'
    )
    expect(() => parseAutomationEventTrigger('linear.mentioned project=Web,')).toThrow(
      'needs project= to list projects'
    )
  })

  it('reads a pasted Slack channel or message link as its channel id', () => {
    expect(
      parseAutomationEventTrigger(
        'slack.mentioned in=https://acme.slack.com/archives/C0123ABCD,https://acme.slack.com/archives/C0999/p1800000000000100?thread_ts=1800000000.000100&cid=C0999,https://app.slack.com/client/T0123/g0456'
      )
    ).toMatchObject({ in: ['C0123ABCD', 'C0999', 'G0456'] })
    expect(
      parseAutomationEventTrigger('slack.message in=https://acme.slack.com/archives/C1')
    ).toEqual(parseAutomationEventTrigger('slack.message in=C1'))
  })

  it('reads a GitHub rule on one pull request', () => {
    expect(parseAutomationEventTrigger('github.ci_failed subject=acme/web#482')).toMatchObject({
      source: 'github',
      event: 'ci_failed',
      subject: 'acme/web#482'
    })
    // One spelling of a GitHub name, so its rule keeps one id.
    const mixed = parseAutomationEventTrigger('github.pr_opened in=Acme/Web subject=Acme/Web#1')
    expect(mixed).toEqual(
      parseAutomationEventTrigger('github.pr_opened in=acme/web subject=acme/web#1')
    )
    expect(mixed).toMatchObject({ in: ['acme/web'], subject: 'acme/web#1' })
  })

  it('normalizes a GitHub run link and round-trips the workflow filter', () => {
    const parse = (spec: string) => parseAutomationEventTrigger(`github.workflow_finished ${spec}`)
    const rule = parse(`run=${WORKFLOW_RUN} contains="[conclusion=failure]"`)
    expect(rule).toMatchObject({
      source: 'github',
      event: 'workflow_finished',
      in: ['acme/widgets'],
      run: '9000000001'
    })
    // A job's link and the run page's Usage tab name the run too.
    for (const suffix of ['/job/132625440486', '/usage', '/usage/', '/', '?pr=8']) {
      expect(parse(`in=Acme/Widgets run=${WORKFLOW_RUN}${suffix}`)).toMatchObject({
        in: ['acme/widgets'],
        run: '9000000001'
      })
    }
    const spec = formatAutomationEventTrigger(rule)
    expect(spec).toBe(
      'github.workflow_finished in=acme/widgets contains=[conclusion=failure] run=9000000001'
    )
    expect(parseAutomationEventTrigger(spec)).toEqual(rule)
    expect(parseAutomationEventTrigger(spec.replace('9000000001', '9000000002')).id).not.toBe(
      rule.id
    )
  })

  it('rejects ambiguous, unrelated or misplaced GitHub workflow run filters', () => {
    const parse = (spec: string) => parseAutomationEventTrigger(`github.workflow_finished ${spec}`)
    for (const link of [
      `${WORKFLOW_RUN}/attempts/2`,
      `${WORKFLOW_RUN}/attempts/2/job/132625440486`
    ]) {
      expect(() => parse(`run=${link}`)).toThrow('without /attempts/')
    }
    for (const run of [
      'https://github.com/acme/widgets/pull/8',
      'https://example.com/a/b/actions/runs/1',
      `${WORKFLOW_RUN}x`,
      'latest'
    ]) {
      expect(() => parse(`run=${run}`)).toThrow("run= takes the run's link")
    }
    expect(() => parseAutomationEventTrigger(`github.ci_failed run=${WORKFLOW_RUN}`)).toThrow(
      'run= is for github.workflow_finished only'
    )
    expect(() => parse(`in=acme/infra run=${WORKFLOW_RUN}`)).toThrow('the run is in acme/widgets')
    expect(() => parse('run=42')).toThrow('run=<id> needs in=')
  })

  it('reads label= on github.labeled only, keeping the id of a rule without it', () => {
    const bug = parseAutomationEventTrigger('github.labeled in=acme/web label="Needs review"')
    expect(bug).toMatchObject({ event: 'labeled', label: 'Needs review' })
    expect(formatAutomationEventTrigger(bug)).toBe(
      'github.labeled in=acme/web label="Needs review"'
    )
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(bug))).toEqual(bug)
    // Its case doesn't make another rule.
    expect(parseAutomationEventTrigger('github.labeled in=acme/web label="needs REVIEW"').id).toBe(
      bug.id
    )
    expect(parseAutomationEventTrigger('github.labeled in=acme/web').id).not.toBe(bug.id)
    expect(() => parseAutomationEventTrigger('github.comment label=bug')).toThrow(
      'label= is for github.labeled only'
    )
    // Blank once trimmed: refused, never saved as a rule on every label.
    expect(() => parseAutomationEventTrigger('github.labeled in=acme/web label="   "')).toThrow(
      'needs label= to name a label'
    )
  })

  it('reads from=me as your own pull requests, on github.pr_opened only', () => {
    const mine = parseAutomationEventTrigger('github.pr_opened in=acme/web from=me')
    expect(mine).toMatchObject({ source: 'github', event: 'pr_opened', fromOwner: true })
    expect(mine).not.toHaveProperty('from')
    expect(formatAutomationEventTrigger(mine)).toBe('github.pr_opened in=acme/web from=me')
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(mine))).toEqual(mine)
    // Beside other people, and however me is written.
    const withDana = parseAutomationEventTrigger('github.pr_opened from=@dana,@Me')
    expect(withDana).toMatchObject({ from: ['@dana'], fromOwner: true })
    expect(formatAutomationEventTrigger(withDana)).toBe('github.pr_opened from=me,@dana')
    // Its own id, and the rules without it keep theirs.
    const anyone = parseAutomationEventTrigger('github.pr_opened in=acme/web')
    expect(mine.id).not.toBe(anyone.id)
    expect(parseAutomationEventTrigger('github.pr_opened from=@dana').id).not.toBe(withDana.id)
    for (const spec of [
      'github.comment from=me',
      'github.pr_pushed from=me',
      'slack.message from=me'
    ]) {
      expect(() => parseAutomationEventTrigger(spec)).toThrow(
        'from=me is for github.pr_opened only'
      )
    }
  })

  it("offers newer GitHub events and webhooks according to the bot's cloud capabilities", () => {
    const bot = { name: 'Scout', github: {} }
    const older = formatAutomationTriggerOptions('github', bot)
    expect(older).not.toContain('github.ci_passed  when')
    expect(older).not.toContain('label=<name>')
    expect(older).toContain('github.ci_failed  when')
    expect(older).toContain("Scout's Orca Cloud doesn't send github.ci_passed")
    expect(offeredEvents('github', bot)).not.toContain('ci_passed')
    expect(offeredEvents('github', bot)).toContain('ci_failed')
    const newer = { ...bot, githubEvents2: true }
    expect(formatAutomationTriggerOptions('github', newer)).toContain('github.ci_passed  when')
    expect(formatAutomationTriggerOptions('github', newer)).toContain('label=<name>')
    expect(formatAutomationTriggerOptions('github', newer)).not.toContain("doesn't send")
    expect(offeredEvents('github', newer)).toContain('security_alert')
    expect(offeredEvents('slack', bot)).toEqual(['mentioned', 'message', 'reaction'])
    expect(formatAutomationTriggerOptions(undefined, { name: 'Scout' })).not.toContain(
      'webhook.call'
    )
    expect(formatAutomationTriggerOptions(undefined, { name: 'Scout', webhooks: true })).toContain(
      'webhook.call'
    )
  })

  it('says which host is not signed in to Orca Cloud, and on a headless server how it signs in', () => {
    const desktop = formatAutomationTriggerOptions(undefined, {
      name: 'Scout',
      cloudSignedOut: true,
      signInServer: null
    })
    expect(desktop).toContain(
      "This computer isn't signed in to Orca Cloud, and Slack, GitHub, Linear and webhook events reach Scout through Orca Cloud"
    )
    expect(desktop).not.toContain('orca auth login')
    // An older host doesn't say whether it has a window: its terminal sign-in stays in view.
    const older = formatAutomationTriggerOptions(undefined, { name: 'Scout', cloudSignedOut: true })
    expect(older).toContain(
      "This computer isn't signed in to Orca Cloud, and Slack, GitHub, Linear and webhook events reach Scout through Orca Cloud"
    )
    expect(older).toContain('On a server with no Orca window, `orca auth login` on it signs it in.')
    const server = formatAutomationTriggerOptions(undefined, {
      name: 'Scout',
      cloudSignedOut: true,
      signInServer: 'box1'
    })
    expect(server).toContain("This Orca server (box1) isn't signed in to Orca Cloud")
    expect(server).toContain('`orca auth login` in a terminal on box1')
  })

  it('parses, formats, describes, and round-trips local Orca lifecycle triggers', () => {
    const itemClosed = parseAutomationEventTrigger(
      'orca.item_closed item=42 bot="Code Reviewer" status=cancelled'
    )
    expect(itemClosed).toMatchObject({
      source: 'orca',
      event: 'item_closed',
      item: 42,
      bot: 'Code Reviewer',
      status: 'canceled'
    })
    expect(formatAutomationEventTrigger(itemClosed)).toBe(
      'orca.item_closed item=42 bot="Code Reviewer" status=canceled'
    )
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(itemClosed))).toEqual(
      itemClosed
    )
    // Bot case and cancelled/canceled alias keep the same rule id.
    expect(
      parseAutomationEventTrigger('orca.item_closed item=42 bot="code reviewer" status=canceled').id
    ).toBe(itemClosed.id)
    expect(describeAutomationEventTrigger(itemClosed)).toBe(
      'an Orca bot item is closed, item #42, for bot Code Reviewer, as canceled'
    )

    const statusChanged = parseAutomationEventTrigger(
      'orca.item_status_changed item=12 bot=Ranger status=needs_you'
    )
    expect(statusChanged).toMatchObject({
      source: 'orca',
      event: 'item_status_changed',
      item: 12,
      bot: 'Ranger',
      status: 'needs_you'
    })
    expect(formatAutomationEventTrigger(statusChanged)).toBe(
      'orca.item_status_changed item=12 bot=Ranger status=needs-you'
    )
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(statusChanged))).toEqual(
      statusChanged
    )
    expect(
      parseAutomationEventTrigger('orca.item_status_changed status=in-progress')
    ).toMatchObject({ status: 'working' })
    expect(parseAutomationEventTrigger('orca.item_status_changed status=in_progress').id).toBe(
      parseAutomationEventTrigger('orca.item_status_changed status=in-progress').id
    )

    const workerSettled = parseAutomationEventTrigger(
      'orca.worker_settled dispatch=ctx_c95ef2c238a3 item=42 outcome=FAILED'
    )
    expect(workerSettled).toMatchObject({
      source: 'orca',
      event: 'worker_settled',
      dispatch: 'ctx_c95ef2c238a3',
      item: 42,
      outcome: 'failed'
    })
    expect(formatAutomationEventTrigger(workerSettled)).toBe(
      'orca.worker_settled dispatch=ctx_c95ef2c238a3 item=42 outcome=failed'
    )
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(workerSettled))).toEqual(
      workerSettled
    )
    expect(describeAutomationEventTrigger(workerSettled)).toBe(
      'an orchestrated worker settles, dispatch ctx_c95ef2c238a3, on item #42, with outcome failed'
    )
  })

  it.each([
    ['orca.unknown', 'Unknown event "orca.unknown"'],
    ['orca.item_closed item=0', 'item= takes a positive item number'],
    ['orca.item_closed item=-5', 'item= takes a positive item number'],
    ['orca.item_closed item=abc', 'item= takes a positive item number'],
    ['orca.item_closed item=1.5', 'item= takes a positive item number'],
    ['orca.item_closed bot="   "', 'needs one value for bot='],
    ['orca.item_closed status=needs-you', 'status= on orca.item_closed must be done or canceled'],
    ['orca.item_closed status=bogus', 'status= must be done or canceled'],
    ['orca.item_closed status=constructor', 'status= must be done or canceled'],
    ['orca.item_closed dispatch=ctx_1', 'Unknown filter "dispatch="'],
    ['orca.item_status_changed status=bogus', 'status= must be planned, in-progress'],
    ['orca.item_status_changed status=constructor', 'status= must be planned, in-progress'],
    ['orca.item_status_changed status=toString', 'status= must be planned, in-progress'],
    ['orca.item_status_changed outcome=succeeded', 'Unknown filter "outcome="'],
    ['orca.worker_settled dispatch="bad id"', 'dispatch= takes a dispatch id'],
    ['orca.worker_settled outcome=crashed', 'outcome= must be one of succeeded, failed, stopped'],
    ['orca.worker_settled bot=Ranger', 'Unknown filter "bot="'],
    ['orca.worker_settled item=0', 'item= takes a positive item number'],
    ['orca.worker_settled dispatch=ctx_1 dispatch=ctx_2', 'needs one value for dispatch=']
  ])('refuses invalid Orca trigger %j', (spec, message) => {
    expect(() => parseAutomationEventTrigger(spec)).toThrow(message)
  })

  it('lists local orca.* triggers in trigger-options even when signed out with no connectors', () => {
    expect(parseAutomationEventSource('orca')).toBe('orca')
    expect(offeredEvents('orca', { name: 'Scout', cloudSignedOut: true })).toEqual([
      'item_closed',
      'item_status_changed',
      'worker_settled'
    ])
    const allOptions = formatAutomationTriggerOptions(undefined, {
      name: 'Scout',
      cloudSignedOut: true,
      signInServer: null
    })
    expect(allOptions).toContain('orca.item_closed')
    expect(allOptions).toContain('orca.item_status_changed')
    expect(allOptions).toContain('orca.worker_settled')
    expect(allOptions).toContain('Checked locally on this Orca runtime without Orca Cloud')

    const orcaOnly = formatAutomationTriggerOptions('orca', { name: 'Scout' })
    expect(orcaOnly).toContain('orca.item_closed')
    expect(orcaOnly).toContain('dispatch=<id>')
    expect(orcaOnly).toContain('For Slack, GitHub and Linear events, `--results-to thread`')
    expect(orcaOnly).toContain('Orca events have no event thread and use `--results-to chat`')
    expect(orcaOnly).not.toContain('slack.mentioned')
  })
})
