// Pin what the main-push lint's attribution and diagnostic report keep under long inputs: policy counts, the first
// commit's SHA, unreadable markers and path notices; and that it looks up only what it can show.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { explainPolicies, main, planExplanation } from './ci-main-push-changed-lint.mjs'
import {
  CONFIG,
  createGitFixture,
  DEBUGGER,
  GIT_TEST_TIMEOUT_MS,
  REPO_ROOT
} from './main-push-git-test-fixture.mjs'
import {
  formatPathRef,
  markdownText,
  MAX_FULL_PATH_CHARS,
  pathId,
  renderAttributionSummary
} from './main-push-report.mjs'
import { attributeFiles, compactAttribution, MAX_COMPACT_CHARS } from './push-attribution.mjs'

const scratch = mkdtempSync(join(tmpdir(), 'orca-main-push-report-'))
const fixture = createGitFixture()
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
  fixture.cleanup()
}, GIT_TEST_TIMEOUT_MS)

async function captureStdout(run) {
  const out = []
  const write = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk) => out.push(String(chunk)))
  try {
    await run()
  } finally {
    write.mockRestore()
  }
  return out.join('')
}

// A failing file about 800 characters long, under four 200-character directories.
const LONG_DIR = Array.from({ length: 4 }, (_, index) => `${String(index).repeat(200)}`).join('/')
const LONG_FILE = `${LONG_DIR}/x.ts`

const policies = [
  {
    dir: '.',
    paths: [`${'p'.repeat(450)}.json`, 'b.json'],
    unreadable: ['u'],
    why: `${'W'.repeat(300)} depends on two inputs, which changed; 1 of its inputs cannot be read`
  },
  {
    dir: '.',
    paths: ['cfg.json'],
    unreadable: ['cfg.json is a script config'],
    why: 'cfg.json was added; 1 of its inputs cannot be read'
  },
  {
    dir: '.',
    paths: [],
    unreadable: ['x'],
    why: `${'L'.repeat(200)}/oxlint.config.ts is a script config whose inputs cannot be read, so its scope is linted on every push`
  },
  ...Array.from({ length: 4 }, (_, index) => ({
    dir: '.',
    paths: [`s${index}.json`],
    unreadable: [],
    why: `s${index}.json changed`
  }))
]
const COUNTS = '7 lint policy change(s) cover it, 3 with unreadable inputs; '

describe('main-push lint attribution report', { timeout: GIT_TEST_TIMEOUT_MS }, () => {
  it('gives each policy input a short, commit-first attribution', () => {
    const sha = 'c'.repeat(40)
    const merged = { status: 'merged', number: 7, author: 'ann' }
    const found = (commits, partial = false) => ({ status: 'found', commits, partial })
    expect(compactAttribution(found([{ sha, pull: merged }]))).toBe('cccccccccc #7')
    expect(
      compactAttribution(
        found([
          { sha, pull: { status: 'none' } },
          { sha, pull: merged }
        ])
      )
    ).toBe('cccccccccc (no merged PR), +1 more commit(s)')
    expect(compactAttribution(found([{ sha, pull: merged }], true))).toBe(
      'cccccccccc #7, possibly more commits'
    )
    expect(compactAttribution(found([]))).toBe('no commit in this push changed it')
    const failed = compactAttribution({ status: 'unavailable', reason: 'r'.repeat(500) })
    expect(failed).toBe(`lookup unavailable: ${'r'.repeat(49)}…`)
    expect(failed.length).toBeLessThanOrEqual(MAX_COMPACT_CHARS)
  })

  // MP-C5-02: counts first, exact clips, and the first change with its commit always whole.
  it('keeps counts, unreadable markers and the first commit within the cell and log budgets', () => {
    for (const compact of [() => 'aaaaaaaaaa #7', () => 'lookup unavailable: HTTP 503']) {
      const cell = explainPolicies(policies, compact, 'this push')
      expect(cell.length).toBeLessThanOrEqual(440)
      const shown = Number(
        /^7 lint policy change\(s\) cover it, 3 with unreadable inputs; (\d) shown: /.exec(
          cell
        )?.[1]
      )
      expect(shown).toBeGreaterThanOrEqual(1)
      const firstInputRef = formatPathRef(policies[0].paths[0], 60)
      expect(cell).toContain(
        `[2 changed input(s), some unreadable] (${firstInputRef}: ${compact()}) ${'W'.repeat(119)}…`
      )
      const line = explainPolicies(policies, compact, 'this push', 800)
      expect(line.length).toBeLessThanOrEqual(800)
      expect(Number(/; (\d) shown: /.exec(line)?.[1])).toBeGreaterThan(shown)
      expect(line).toContain('[1 changed input(s), some unreadable] (cfg.json: ')
      expect(line).toContain(
        '[0 changed input(s), some unreadable] (no changed input in this push can be named: its inputs cannot be read)'
      )
    }
  })

  it('makes no GitHub request when there is nothing to look up', async () => {
    let calls = 0
    const api = async () => {
      calls += 1
      return {}
    }
    const result = await attributeFiles([], { base: 'b', head: 'h', repo: 'o/r', ref: 'main', api })
    expect(calls).toBe(0)
    expect(result.size).toBe(0)
  })

  // MP-C5-02 and MP-C6-01 end to end: a long failing filename, a long cause and a long first input; the final
  // log line and summary cell keep the counts and the SHA; only inputs the report can show are looked up.
  it('keeps counts and the first SHA in the final log and summary, and looks up only shown inputs', async () => {
    const origin = fixture.makeOrigin()
    const head = fixture.commit(
      origin,
      { '.oxlintrc.json': CONFIG, [LONG_FILE]: DEBUGGER },
      'setup'
    )
    const planPath = join(scratch, 'policy-plan.json')
    writeFileSync(
      planPath,
      JSON.stringify({
        event: 'push',
        base: head,
        head,
        scope: 's',
        touched: [],
        files: [],
        overlap: [],
        dirs: ['.'],
        policies,
        unrepresentable: []
      })
    )
    const cases = [
      { outage: false, firstCause: `${head.slice(0, 10)} #7` },
      { outage: true, firstCause: 'lookup unavailable: HTTP 503' }
    ]
    for (const [index, { outage, firstCause }] of cases.entries()) {
      const lookedUp = []
      const api = async (path) => {
        if (outage) {
          throw new Error('HTTP 503')
        }
        if (path.startsWith('compare/')) {
          return { total_commits: 1, commits: [{ sha: head }] }
        }
        if (path.startsWith('commits?')) {
          lookedUp.push(decodeURIComponent(/path=([^&]+)/.exec(path)[1]))
          return [{ sha: head, author: { login: 'ann' }, commit: { message: 'x (#7)' } }]
        }
        return [
          {
            number: 7,
            merged_at: 'x',
            user: { login: 'ann' },
            base: { ref: 'main', repo: { full_name: 'o/r' } }
          }
        ]
      }
      const summaryPath = join(scratch, `policy-summary-${index}.md`)
      const env = {
        MAIN_PUSH_LINT_PLAN: planPath,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_STEP_SUMMARY: summaryPath
      }
      const log = await captureStdout(() =>
        main({ env, root: origin, invocationRoot: REPO_ROOT, api })
      )
      const line = log.split('\n').find((text) => text.includes(': not changed in this push'))
      expect(line.length).toBeLessThanOrEqual(1_000)
      const longFileRef = formatPathRef(LONG_FILE)
      const firstInputRef = formatPathRef(policies[0].paths[0], 60)
      expect(
        line.startsWith(`${longFileRef}: not changed in this push; linted because ${COUNTS}`)
      ).toBe(true)
      expect(line).toContain(
        `[2 changed input(s), some unreadable] (${firstInputRef}: ${firstCause})`
      )
      const cell = readFileSync(summaryPath, 'utf8')
        .split('\n')
        .find((text) => text.includes(markdownText('not changed in this push')))
      expect(cell).toContain(`| <code>${pathId(LONG_FILE)}</code> |`)
      expect(cell).toContain(markdownText(COUNTS))
      expect(cell).toContain(markdownText(`: ${firstCause})`))
      // The cell is never cut: it ends on a clipped cause or source, never on a truncation note.
      expect(cell).not.toMatch(/more characters&#41; \|$/)
      if (!outage) {
        // b.json is a second input the report never shows, so it is not looked up.
        expect(lookedUp).not.toContain('b.json')
        for (const input of lookedUp) {
          expect(line).toContain(input.length > 60 ? pathId(input) : `${input}: `)
        }
      }
    }
  })

  // MP-C5-04: when tracked files cannot be read, the unverified notice leads every surface, whatever follows.
  it('keeps the verdict and the unverified notice when mapping reported paths fails', async () => {
    const dir = join(scratch, 'not-a-repo')
    mkdirSync(join(dir, LONG_DIR), { recursive: true })
    writeFileSync(join(dir, '.oxlintrc.json'), CONFIG)
    writeFileSync(join(dir, LONG_FILE), DEBUGGER)
    const planPath = join(scratch, 'plan.json')
    writeFileSync(
      planPath,
      JSON.stringify({
        event: 'push',
        base: 'a'.repeat(40),
        head: 'b'.repeat(40),
        scope: 'the files this push changed',
        touched: [LONG_FILE],
        files: [LONG_FILE],
        overlap: [],
        dirs: [],
        policies: [],
        unrepresentable: []
      })
    )
    const summaryPath = join(scratch, 'unverified-summary.md')
    let exit
    let apiCalls = 0
    const api = async () => {
      apiCalls += 1
      return []
    }
    const text = await captureStdout(async () => {
      exit = await main({
        env: {
          MAIN_PUSH_LINT_PLAN: planPath,
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_STEP_SUMMARY: summaryPath
        },
        root: dir,
        invocationRoot: REPO_ROOT,
        api
      })
    })
    const notice = '[path unverified: tracked files could not be read]'
    const longFileRef = formatPathRef(LONG_FILE)
    expect(exit).toBe(1)
    expect(text).toContain(
      'Could not map reported paths to tracked files, so paths are shown as oxlint printed them: '
    )
    expect(text).not.toContain('::error file=')
    expect(text).toContain(
      `::error title=eslint(no-debugger)::${notice} oxlint reported ${longFileRef}:1:1: `
    )
    expect(text.split('\n').some((line) => line.startsWith(`${notice} ${longFileRef}:1:1`))).toBe(
      true
    )
    expect(text).toContain(
      `Full path ${pathId(LONG_FILE)} (${LONG_FILE.length} chars): ${LONG_FILE}`
    )
    const summary = readFileSync(summaryPath, 'utf8')
    expect(summary).toContain(`| <code>${pathId(LONG_FILE)}</code> | <code>${markdownText(notice)}`)
    expect(summary).toContain('#### Full paths')
    expect(summary).toContain(
      `| <code>${pathId(LONG_FILE)}</code> | <code>${markdownText(LONG_FILE, MAX_FULL_PATH_CHARS)}</code> |`
    )
    expect(text).toContain(
      ': not attributed: tracked files could not be read, so this printed path is unverified'
    )
    expect(apiCalls).toBe(0)
  })

  // C8, the qualifier class: paths and causes well over 1,500 characters, through main() and a stand-in oxlint
  // (no file system here holds such paths; Git's index can), into the final log and summary. Every status or
  // qualifier must survive in every line that carries one.
  it('keeps every qualifier in every rendered line with paths and causes over 1,500 characters', async () => {
    const long = (tag) => `${tag}/${'d'.repeat(1_600)}`
    const touchedFile = `${long('t')}/x.ts`
    const governedFile = `${long('o')}/y.ts`
    const slashFile = `${long('a')}/b.ts`
    const backslashFile = `${long('a')}\\b.ts`
    const opaqueConfig = `${long('o')}/oxlint.config.ts`
    const plainConfig = `${long('p')}/.oxlintrc.json`
    const fakeRoot = join(scratch, 'fake-oxlint')
    mkdirSync(join(fakeRoot, 'node_modules/oxlint/bin'), { recursive: true })
    writeFileSync(
      join(fakeRoot, 'node_modules/oxlint/package.json'),
      JSON.stringify({ name: 'oxlint', bin: { oxlint: 'bin/oxlint.mjs' } })
    )
    writeFileSync(
      join(fakeRoot, 'node_modules/oxlint/bin/oxlint.mjs'),
      "import { readFileSync } from 'node:fs'\nprocess.stdout.write(readFileSync(process.env.FAKE_OXLINT_OUTPUT, 'utf8'))\nprocess.exitCode = 1\n"
    )
    const error = (file) =>
      `::error file=${file},line=1,endLine=1,col=1,endColumn=2,title=eslint(no-debugger)::${file}:1:1: \`debugger\` statement is not allowed`
    // oxlint prints the backslash file's name with a slash, so slashFile is printed twice.
    const outputPath = join(scratch, 'fake-oxlint-output.txt')
    writeFileSync(
      outputPath,
      `${[touchedFile, governedFile, slashFile, slashFile].map(error).join('\n')}\nFinished in 1ms on 4 files using 1 threads.\n`
    )
    const policies = [
      {
        dir: long('o'),
        paths: [opaqueConfig],
        unreadable: [`${opaqueConfig} is a script config whose inputs cannot be read`],
        why: `${opaqueConfig} was added; 1 of its inputs cannot be read`
      },
      { dir: long('p'), paths: [plainConfig], unreadable: [], why: `${plainConfig} changed` }
    ]
    const planPath = join(scratch, 'long-plan.json')
    writeFileSync(
      planPath,
      JSON.stringify({
        event: 'push',
        base: 'a'.repeat(40),
        head: 'b'.repeat(40),
        scope: 'the files this push changed',
        touched: [touchedFile],
        files: [touchedFile],
        overlap: [],
        dirs: [long('o'), long('p')],
        policies,
        unrepresentable: []
      })
    )
    const api = async (path) =>
      path.startsWith('compare/')
        ? { total_commits: 1, commits: [{ sha: 'c'.repeat(40) }] }
        : path.startsWith('commits?')
          ? [{ sha: 'c'.repeat(40), author: { login: 'ann' }, commit: { message: 'x (#7)' } }]
          : [
              {
                number: 7,
                merged_at: 'x',
                user: { login: 'ann' },
                base: { ref: 'main', repo: { full_name: 'o/r' } }
              }
            ]
    // A repository whose index alone holds the long names, so the tracked-path lookup works.
    const repo = fixture.makeOrigin()
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: '' })
      .toString()
      .trim()
    for (const file of [touchedFile, governedFile, slashFile, backslashFile]) {
      execFileSync('git', ['update-index', '--add', '--index-info'], {
        cwd: repo,
        input: `100644 ${blob}\t${file}\n`
      })
    }
    const notRepo = join(scratch, 'long-not-a-repo')
    mkdirSync(notRepo)
    const previous = process.env.FAKE_OXLINT_OUTPUT
    process.env.FAKE_OXLINT_OUTPUT = outputPath
    const run = async (root, tag) => {
      const summaryPath = join(scratch, `long-summary-${tag}.md`)
      const env = {
        MAIN_PUSH_LINT_PLAN: planPath,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_STEP_SUMMARY: summaryPath
      }
      const log = await captureStdout(() => main({ env, root, invocationRoot: fakeRoot, api }))
      return { lines: log.split('\n'), summary: readFileSync(summaryPath, 'utf8').split('\n') }
    }
    try {
      const indexed = await run(repo, 'indexed')
      const unindexed = await run(notRepo, 'unindexed')
      for (const { lines } of [indexed, unindexed]) {
        // No line runs past the log's cut, so nothing after the cut can hold a qualifier.
        expect(lines.every((line) => line.length <= 1_100)).toBe(true)
        expect(lines).toContainEqual(
          expect.stringMatching(
            /^Linting aaaaaaaaaa\.\.bbbbbbbbbb \(the files this push changed\): 1 changed candidate file\(s\), 1 named explicitly; walking 2 director\(ies\): /
          )
        )
        expect(lines).toContainEqual(
          expect.stringMatching(
            new RegExp(
              `^Lint policy changed \\[1 unreadable input\\(s\\)\\]: linting everything under \\[${pathId(long('o'))}\\] o/d+…d+, because \\[${pathId(opaqueConfig)}\\] .* was added; 1 of its inputs cannot be read$`
            )
          )
        )
        expect(lines).toContainEqual(
          expect.stringMatching(
            new RegExp(
              `^Lint policy changed: linting everything under \\[${pathId(long('p'))}\\] p/d+…d+, because \\[${pathId(plainConfig)}\\] .* changed$`
            )
          )
        )
      }
      const at = (lines, start) => lines.filter((line) => line.startsWith(start))
      // Readable index: the backslash pair is uncertain on POSIX; touched and governed files keep short ids, line:col, rule and message.
      const uncertain = '[path uncertain: '
      if (process.platform !== 'win32') {
        expect(at(indexed.lines, `${uncertain}`).length).toBeGreaterThanOrEqual(3)
        expect(indexed.lines).toContainEqual(
          expect.stringMatching(
            /^\[path uncertain: .*: not attributed: oxlint reported a path matching 2 tracked file\(s\)$/
          )
        )
        expect(indexed.lines).toContainEqual(
          expect.stringMatching(/^::error title=eslint\(no-debugger\)::\[path uncertain: /)
        )
      }
      expect(indexed.lines).toContainEqual(
        expect.stringMatching(
          new RegExp(
            `^\\[${pathId(touchedFile)}\\] t/d+…d+/x\\.ts:1:1 eslint\\(no-debugger\\) \`debugger\` statement is not allowed$`
          )
        )
      )
      expect(indexed.lines).toContainEqual(
        expect.stringMatching(
          new RegExp(
            `^\\[${pathId(touchedFile)}\\] t/d+…d+/x\\.ts: changed in this push by #7 by @ann`
          )
        )
      )
      expect(indexed.lines).toContainEqual(
        expect.stringMatching(
          new RegExp(
            `^\\[${pathId(governedFile)}\\] o/d+…d+/y\\.ts: not changed in this push; linted because 1 lint policy change\\(s\\) cover it, 1 with unreadable inputs; 1 shown: \\[1 changed input\\(s\\), some unreadable\\] \\(\\[${pathId(opaqueConfig)}\\] .*: cccccccccc #7\\) .* was added; 1 of its inputs cannot be read$`
          )
        )
      )
      // Full path index lines are emitted separately without qualifiers.
      expect(
        indexed.lines.some((line) => line.startsWith(`Full path ${pathId(touchedFile)} (`))
      ).toBe(true)
      expect(
        indexed.lines.some((line) => line.startsWith(`Full path ${pathId(opaqueConfig)} (`))
      ).toBe(true)
      // Unreadable index: every printed path is unverified, first, on every surface.
      const unverified = '[path unverified: tracked files could not be read]'
      expect(at(unindexed.lines, `${unverified} [${pathId(touchedFile)}] t/`).length).toBe(2)
      expect(at(unindexed.lines, `${unverified} [${pathId(governedFile)}] o/`).length).toBe(2)
      expect(
        at(unindexed.lines, `::error title=eslint(no-debugger)::${unverified} oxlint reported `)
          .length
      ).toBe(4)
      // Summaries: stable row ids, unreadable status, path notices, and deduplicated Full paths index.
      for (const { summary, notice, checkNotice } of [
        { summary: indexed.summary, notice: uncertain, checkNotice: process.platform !== 'win32' },
        { summary: unindexed.summary, notice: unverified, checkNotice: true }
      ]) {
        const joined = summary.join('\n')
        expect(joined).toContain(markdownText('[1 unreadable input(s)] '))
        expect(joined).toContain('#### Full paths')
        expect(joined).toContain(`| <code>${pathId(touchedFile)}</code> |`)
        expect(joined).toContain(`| <code>${pathId(governedFile)}</code> |`)
        // Full paths table is deduplicated across lint and attribution summaries for already-listed ids.
        expect(
          summary.filter((line) =>
            line.startsWith(`| <code>${pathId(touchedFile)}</code> | <code>t/`)
          )
        ).toHaveLength(1)
        if (checkNotice) {
          expect(summary.some((line) => line.includes(`| <code>${markdownText(notice)}`))).toBe(
            true
          )
        }
      }
      expect(indexed.summary.join('\n')).toContain(
        markdownText('1 lint policy change(s) cover it, 1 with unreadable inputs; 1 shown: ')
      )
    } finally {
      if (previous === undefined) {
        delete process.env.FAKE_OXLINT_OUTPUT
      } else {
        process.env.FAKE_OXLINT_OUTPUT = previous
      }
    }
  })

  it('keeps attribution/policy ref spans exact through clipping, stages rejected policy IDs, and validates canonical identities', () => {
    const [pathA, pathB] = ['a', 'b'].map((ch) => `dir/${ch.repeat(140)}/${ch}.json`)
    const forcedB = pathId(pathB)
    const file = `dir/${'m'.repeat(160)}/x.ts`

    // Contradictory standalone rows fail fast without mutating caller assignedIds.
    const untouchedIds = new Map()
    expect(() =>
      renderAttributionSummary(
        [
          {
            file: 'a.ts',
            description: `see [${forcedB}].`,
            longPaths: new Map([[forcedB, pathA]])
          },
          { file: 'b.ts', description: `see [${forcedB}].`, longPaths: new Map([[forcedB, pathB]]) }
        ],
        { assignedIds: untouchedIds }
      )
    ).toThrow(RangeError)
    expect(untouchedIds.size).toBe(0)

    // Clipped notice/description refs drop out even when literal `[id]@2x.png` survives before the cut.
    for (const withSpans of [false, true]) {
      const clippedIds = new Map()
      const desc = `[${forcedB}]@2x.png ${'d'.repeat(495)} [${forcedB}]`
      const notice = `${'n'.repeat(420)} [${forcedB}]`
      const attr = renderAttributionSummary(
        [
          {
            file,
            notice,
            description: desc,
            longPaths: new Map([[forcedB, pathB]]),
            ...(withSpans
              ? {
                  noticeRefs: [[forcedB, pathB, notice.lastIndexOf('['), notice.length]],
                  descriptionRefs: [[forcedB, pathB, desc.lastIndexOf('['), desc.length]]
                }
              : {})
          }
        ],
        { assignedIds: clippedIds }
      )
      expect(attr).not.toContain('more characters')
      expect(attr).not.toContain(`| <code>${forcedB}</code> |`)
      expect(clippedIds.has(forcedB)).toBe(false)
    }

    // planExplanation drops clipped why refs despite earlier literal `[id]@2x.png` and does not reserve rejected policy IDs.
    const [planIds, planReg, rawIds, rawReg] = [new Map(), new Map(), new Map(), new Map()]
    const p1Input = `dir/${'p'.repeat(140)}/p.json`
    const p1Why = `[${forcedB}]@2x.png ${'z'.repeat(115)} [${forcedB}]`
    const p1 = {
      dir: 'p1',
      paths: [p1Input],
      unreadable: [],
      why: p1Why,
      longPaths: [[forcedB, pathB, p1Why.lastIndexOf('['), p1Why.length]]
    }
    const p2 = { dir: 'p2', paths: [pathA], unreadable: [], why: `${'w'.repeat(250)} changed` }
    const explained = planExplanation(
      [p1, p2],
      () => `aaaaaaaaaa #1 ${'b'.repeat(40)}`,
      'this push',
      440,
      planReg,
      planIds
    )
    expect([
      explained.shown.length,
      planReg.has(pathId(p1Input)),
      planReg.has(forcedB),
      planIds.has(forcedB),
      planIds.has(pathId(pathA))
    ]).toEqual([1, true, false, false, false])

    // Raw-byte formatPathRef entries share assignedIds cleanly with renderAttributionSummary without false RangeError.
    const rawDisplay = `dir/${'x'.repeat(140)}/bad\\xff.ts`
    const rawId = pathId(rawDisplay, { rawBytes: true })
    const rawRef = formatPathRef(rawDisplay, 120, rawReg, { rawBytes: true, assignedIds: rawIds })
    const rawAttr = renderAttributionSummary(
      [{ file: 'a.ts', description: `see ${rawRef}`, longPaths: rawReg }],
      { assignedIds: rawIds }
    )
    expect(rawAttr).toContain(`| <code>${rawId}</code> |`)

    // Pre-clip standalone token spans keep prose refs (`[id]…`, `[see id], next`, `([id]), next`) indexed,
    // reject filename punctuation (`[id]…notes.ts`, `[see id],notes.ts`, `([id]),notes.ts`, `foo([id])`),
    // and prevent bare 18-char IDs before `]` from clipping mid-ID.
    const pathC = `dir/${'c'.repeat(140)}/c.json`
    const [idA, idC] = [pathId(pathA), pathId(pathC)]
    const row = (f, d, id, p) => ({ file: f, description: d, longPaths: new Map([[id, p]]) })
    const edgeAttr = renderAttributionSummary([
      row('edge.ts', `${'x'.repeat(477)} [${forcedB}] tail`, forcedB, pathB),
      row('bare.ts', `[${'y'.repeat(489)} ${idA}]`, idA, pathA),
      row('bare-kept.ts', `[see ${idC}], next`, idC, pathC),
      row(
        'hostile-files.ts',
        `[${idA}]…notes.ts [see ${idA}],notes.ts ([${idA}]),notes.ts foo([${idA}]) ${'z'.repeat(450)} [${idA}]`,
        idA,
        pathA
      )
    ])
    expect([
      edgeAttr.includes(`| <code>${forcedB}</code> | <code>${markdownText(pathB)}</code> |`),
      edgeAttr.includes(`| <code>${idC}</code> | <code>${markdownText(pathC)}</code> |`),
      edgeAttr.includes(`| <code>${idA}</code> |`),
      edgeAttr.includes(`${idA.slice(0, 8)}…`)
    ]).toEqual([true, true, false, false])
  })

  it('drops clipped policy log refs even when a literal `[id].json` survives earlier in the saved plan', async () => {
    const dir = join(scratch, 'saved-plan-clip')
    mkdirSync(dir, { recursive: true })
    const longCfg = `cfg/${'p'.repeat(180)}/.oxlintrc.json`
    const cfgId = pathId(longCfg)
    const why = `[${cfgId}].json ${'z'.repeat(960)} [${cfgId}]`
    const planPath = join(scratch, 'saved-plan-clip.json')
    writeFileSync(
      planPath,
      JSON.stringify({
        event: 'push',
        base: 'a'.repeat(40),
        head: 'b'.repeat(40),
        scope: 's',
        touched: [],
        files: [],
        overlap: [],
        dirs: [],
        policies: [
          {
            dir: '.',
            paths: ['a.json'],
            unreadable: [],
            why,
            longPaths: [[cfgId, longCfg, why.lastIndexOf('['), why.length]]
          }
        ],
        unrepresentable: []
      })
    )
    const log = await captureStdout(() =>
      main({ env: { MAIN_PUSH_LINT_PLAN: planPath }, root: dir, invocationRoot: REPO_ROOT })
    )
    expect(log).toContain(`[${cfgId}].json`)
    expect(log).not.toContain(`Full path ${cfgId}`)
  })
})
