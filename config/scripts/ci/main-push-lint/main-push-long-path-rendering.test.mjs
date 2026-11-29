// Pin bounded long-path rendering, stable short row IDs, escaped budgets, full-path index hygiene, and unstarted-batch wording (#52295).
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  createReporter,
  planExplanation,
  reportDiagnostics,
  reportIncomplete,
  reportLongPaths
} from './ci-main-push-changed-lint.mjs'
import { createGitFixture, GIT_TEST_TIMEOUT_MS } from './main-push-git-test-fixture.mjs'
import { changedPaths } from './main-push-range.mjs'
import {
  assignPathId,
  chunkFullPathForLog,
  describeLocation,
  escapedLength,
  formatBoundedPathList,
  formatPathRef,
  formatPolicyWhy,
  logLine,
  logText,
  markdownText,
  MAX_FULL_PATH_CHARS,
  MAX_LOG_LINE_CHARS,
  pathId,
  pathNotice,
  renderAttributionSummary,
  renderLintSummary,
  renderLongPathsSummary
} from './main-push-report.mjs'
import { policyChanges } from './oxlint-policy.mjs'
import { compactAttribution } from './push-attribution.mjs'

const fixture = createGitFixture()
afterAll(fixture.cleanup, GIT_TEST_TIMEOUT_MS)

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

function decodeHtmlEntities(text) {
  return text.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
}

function summaryFor(overrides) {
  return renderLintSummary({
    range: 'a..b',
    scope: 's',
    candidates: 0,
    linted: 0,
    diagnostics: [],
    incomplete: [],
    ...overrides
  })
}

const diag = (file, line = 1, col = 1, message = 'm', extra = {}) => ({
  file,
  line,
  col,
  rule: 'r',
  message,
  ...extra
})

const mkPolicy = (dir, cfg = `${dir === '.' ? '' : `${dir}/`}.oxlintrc.json`) => ({
  dir,
  paths: [cfg],
  unreadable: [],
  why: `${cfg} changed`
})

const mkBatch = (files, extra = {}) => ({
  files,
  ran: false,
  partial: false,
  reason: 'not run: the lint time budget ran out',
  output: '',
  ...extra
})

const gitOut = (cwd, args, input) =>
  execFileSync('git', args, { cwd, ...(input === undefined ? {} : { input }) })
    .toString()
    .trim()

const commitTree = (cwd, tree) =>
  gitOut(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@e.com', 'commit-tree', tree, '-m', 't'])

function commitBlobTree(repo, entries) {
  const indexInput = Buffer.concat(
    entries.map(([file, content]) => {
      const blob = gitOut(repo, ['hash-object', '-w', '--stdin'], content)
      return Buffer.concat([
        Buffer.from(`100644 ${blob}\t`),
        Buffer.isBuffer(file) ? file : Buffer.from(file),
        Buffer.from('\n')
      ])
    })
  )
  gitOut(repo, ['update-index', '--add', '--index-info'], indexInput)
  return commitTree(repo, gitOut(repo, ['write-tree']))
}

describe('main-push long-path rendering and unstarted-batch wording', () => {
  it('assigns distinct stable short ids to colliding long paths, keeps qualifiers ahead, and rewords not-started batches', async () => {
    const headSeg = `dir/${'a'.repeat(796)}`
    const tailSeg = `${'z'.repeat(795)}/x.ts`
    const fileA = `${headSeg}/ONE/${tailSeg}`
    const fileB = `${headSeg}/TWO/${tailSeg}`
    const ambigA = `${headSeg}/amb/leaf.ts`
    const ambigB = `${headSeg}/amb\\leaf.ts`
    expect(pathId(fileA)).not.toBe(pathId(fileB))
    expect(pathId(ambigA)).not.toBe(pathId(ambigB))

    const ambigDiag = diag(ambigA, 42, 7, 'debugger not allowed', {
      rule: 'eslint(no-debugger)',
      ambiguous: [ambigA, ambigB]
    })
    const ambigLine = logLine(ambigDiag, MAX_LOG_LINE_CHARS, new Map())
    expect(ambigLine.length).toBeLessThanOrEqual(MAX_LOG_LINE_CHARS)
    expect(ambigLine).toContain('[path uncertain: 2 tracked match(es): ')
    expect(ambigLine).toContain(pathId(ambigA))
    expect(ambigLine).toContain(pathId(ambigB))
    expect(ambigLine).toContain(':42:7 eslint(no-debugger) debugger not allowed')

    const seenLongPaths = new Set()
    const longDir = `pkg/${'d'.repeat(600)}`
    const notRunBatch = mkBatch(Array.from({ length: 15 }, (_, i) => `${longDir}/item-${i}.ts`))
    const lintSummary = summaryFor({
      candidates: 2,
      dirs: [longDir],
      policies: [mkPolicy(longDir)],
      linted: 2,
      diagnostics: [diag(fileA, 10, 2, 'first'), diag(fileB, 20, 3, 'second'), ambigDiag],
      incomplete: [notRunBatch],
      overlap: [fileA],
      repeatsUncertain: true,
      seenLongPaths
    })

    // Not-started batch covering a policy scope must never say "is linted" or "Walked directories".
    expect(lintSummary).not.toContain('is linted')
    expect(lintSummary).not.toContain('Walked directories')
    expect(lintSummary).toContain(
      'Lint policy changed; the whole scope it governs was planned to be linted, but at least one batch never started'
    )
    expect(lintSummary).toContain('#### 15 path(s) were not linted (not run')
    expect(lintSummary).toContain('Paths (10 of 15 shown; 5 more): ')

    // Coverage qualifiers exist and appear before the planned directories list.
    const countedTwiceOffset = lintSummary.indexOf('may be counted twice')
    const incompleteOffset = lintSummary.indexOf('never reached oxlint, so coverage is incomplete')
    const plannedDirsOffset = lintSummary.indexOf('Planned directories (1):')
    expect(Math.min(countedTwiceOffset, incompleteOffset, plannedDirsOffset)).toBeGreaterThan(-1)
    expect(Math.max(countedTwiceOffset, incompleteOffset)).toBeLessThan(plannedDirsOffset)

    // Colliding long paths get distinct row IDs and intact :line:col in the Failure table + Full paths index.
    const summaryLines = lintSummary.split('\n')
    const failureRowA = summaryLines.find((l) =>
      l.startsWith(`| <code>${pathId(fileA)}</code> | <code>&#91;`)
    )
    const failureRowB = summaryLines.find((l) =>
      l.startsWith(`| <code>${pathId(fileB)}</code> | <code>&#91;`)
    )
    expect(failureRowA).toBeDefined()
    expect(failureRowB).toBeDefined()
    expect(failureRowA).not.toBe(failureRowB)
    expect(failureRowA).toContain(markdownText(':10:2'))
    expect(failureRowB).toContain(markdownText(':20:3'))
    expect(lintSummary).toContain(
      `| <code>${pathId(fileA)}</code> | <code>${markdownText(fileA, MAX_FULL_PATH_CHARS)}</code> |`
    )
    expect(lintSummary).toContain(
      `| <code>${pathId(fileB)}</code> | <code>${markdownText(fileB, MAX_FULL_PATH_CHARS)}</code> |`
    )

    // Attribution summary reuses the exact same distinct IDs and does not duplicate already-printed Full paths.
    const attrSummary = renderAttributionSummary(
      [
        { file: fileA, description: '#1 by @ann (aaaaaaaaaa)' },
        { file: fileB, description: '#2 by @bob (bbbbbbbbbb)' }
      ],
      { seenLongPaths }
    )
    expect(attrSummary).toContain(`| <code>${pathId(fileA)}</code> |`)
    expect(attrSummary).toContain(`| <code>${pathId(fileB)}</code> |`)
    expect(attrSummary).not.toContain('#### Full paths')

    // Unfinished batch and unpassable non-UTF-8 path are distinguished cleanly without "is linted".
    const unfinishedSummary = summaryFor({
      candidates: 1,
      dirs: ['.'],
      policies: [mkPolicy('.')],
      incomplete: [mkBatch(['.'], { ran: true, reason: 'killed by SIGKILL' })]
    })
    expect(unfinishedSummary).not.toContain('is linted')
    expect(unfinishedSummary).toContain(
      'Lint policy changed; the whole scope it governs was planned to be linted, but at least one batch did not finish'
    )

    for (const [policyDir, rawChild] of [
      ['.', 'bad\\xff.ts'],
      ['café', 'caf\\xc3\\xa9/\\xff.ts'],
      ['a\\b', 'a\\\\b/\\xff.ts']
    ]) {
      const unpassableSummary = summaryFor({
        candidates: 1,
        dirs: [policyDir],
        policies: [mkPolicy(policyDir)],
        linted: 1,
        incomplete: [
          mkBatch([rawChild], {
            unpassable: true,
            reason: 'the path is not valid UTF-8, so it cannot be passed to oxlint exactly'
          })
        ]
      })
      expect(unpassableSummary).not.toContain('is linted')
      expect(unpassableSummary).not.toContain('never started')
      expect(unpassableSummary).toContain(
        'Lint policy changed; the whole scope it governs was planned to be linted, but at least one non-UTF-8 path could not be passed to oxlint'
      )
    }

    // Incomplete log lines put omission counts before long paths, and every Full path log line stays <= MAX_LOG_LINE_CHARS.
    const incompleteLog = await captureStdout(() => {
      const reporter = createReporter({})
      const longRegistry = new Map()
      reportIncomplete([notRunBatch], reporter, longRegistry)
      longRegistry.set(pathId('##['.repeat(300)), '##['.repeat(300))
      reportLongPaths(longRegistry, new Set(), reporter)
    })
    const notLintedLine = incompleteLog.split('\n').find((line) => line.startsWith('Not linted ('))
    expect(notLintedLine).toMatch(/^Not linted \(\d+ of 15 shown; \d+ more\): \[p-/)
    expect(notLintedLine.length).toBeLessThanOrEqual(MAX_LOG_LINE_CHARS)
    for (const line of incompleteLog.split('\n').filter((l) => l.startsWith('Full path '))) {
      expect(line.length).toBeLessThanOrEqual(MAX_LOG_LINE_CHARS)
      expect(line).not.toContain('##[')
    }
  })

  it('enforces escaped log/cell/annotation bounds and neutralizes Unicode whitespace before workflow commands', async () => {
    // Unicode whitespace before `::` is neutralized; U+0085 (NEL) is explicitly escaped as \u0085.
    for (const ws of ['\u00A0', '\u3000', '\uFEFF']) {
      expect(logText(`${ws}::stop-commands::x.ts`)).toBe(`${ws}\\u003a:stop-commands::x.ts`)
    }
    expect(logText('\u0085::stop-commands::x.ts')).toBe('\\u0085::stop-commands::x.ts')

    // Even three 217-char tab-heavy ambiguous paths stay within MAX_LOG_LINE_CHARS and 500-char visible cell limits.
    const tabPaths = [0, 1, 2].map((i) => `${'a\t'.repeat(105)}${i}.ts`)
    const tabDiagnostic = diag(tabPaths[0], 42, 7, 'x'.repeat(1_200), {
      rule: 'eslint(no-debugger)',
      ambiguous: tabPaths
    })
    const diagLine = logLine(tabDiagnostic, MAX_LOG_LINE_CHARS, new Map())
    expect(diagLine.length).toBeLessThanOrEqual(MAX_LOG_LINE_CHARS)
    expect(diagLine).toContain(':42:7 eslint(no-debugger) ')
    const locationCell = decodeHtmlEntities(
      markdownText(describeLocation(tabDiagnostic, new Map()))
    )
    expect(locationCell.length).toBeLessThanOrEqual(500)
    expect(locationCell).toContain(':42:7')

    // Plain ASCII message over 1,000 chars still stays strictly <= MAX_LOG_LINE_CHARS including truncation note.
    const asciiLine = logLine(diag('a.ts', 1, 1, 'm'.repeat(1_500)))
    expect(asciiLine.length).toBeLessThanOrEqual(MAX_LOG_LINE_CHARS)
    expect(asciiLine).toContain('more characters)')

    // Locationless annotations escape newlines in path text so `%0A` cannot decode into line breaks in GitHub UI.
    const newlinePath = `dir/${'a'.repeat(510)}\ninjected.ts`
    const annOut = await captureStdout(() => {
      reportDiagnostics([diag(newlinePath, 3, 4, 'bad')], 1, createReporter({}), new Map())
    })
    const annLine = annOut.split('\n').find((line) => line.startsWith('::error '))
    expect(annLine).toContain('\\u000a')
    expect(annLine).not.toContain('%0A')
  })

  it(
    'propagates real policyChanges long paths, handles $& literally, prevents mid-ID clips, and distinguishes non-UTF-8 byte paths',
    { timeout: GIT_TEST_TIMEOUT_MS },
    async () => {
      const repo = fixture.makeOrigin()
      const longCfgDir = `sub/${'c'.repeat(340)}`
      const longScriptCfg = `${longCfgDir}/oxlint.config.ts`
      const longJsonDir = `pkg/${'j'.repeat(340)}`
      const longJsonCfg = `${longJsonDir}/.oxlintrc.json`
      const longBases = Array.from({ length: 4 }, (_, i) => `shared/${'b'.repeat(340)}-${i}.json`)
      const headSha = commitBlobTree(repo, [
        [longScriptCfg, 'export default {}\n'],
        [longJsonCfg, JSON.stringify({ extends: longBases.map((base) => `../../${base}`) })],
        ...longBases.map((base) => [base, '{ "rules": {} }\n'])
      ])

      const editedPolicies = await policyChanges(
        [
          { status: 'A', path: longScriptCfg },
          ...longBases.map((base) => ({ status: 'M', path: base }))
        ],
        { base: headSha, head: headSha, cwd: repo }
      )
      const scriptPolicy = editedPolicies.find((policy) => policy.dir === longCfgDir)
      const extendsPolicy = editedPolicies.find((policy) => policy.dir === longJsonDir)
      expect(scriptPolicy.why).toContain('config was added; 1 of its inputs cannot be read:')
      expect(scriptPolicy.why).toContain(pathId(longScriptCfg))
      expect(extendsPolicy.why).toContain('extends 4 changed input(s):')
      expect(extendsPolicy.why).toContain(pathId(longJsonCfg))

      // Four long changed inputs and tab-heavy lookup errors stay within 440/500 budgets with zero mid-ID cuts.
      const fourInputPaths = new Map()
      const { text: fourText } = planExplanation(
        [extendsPolicy],
        () => 'aaaaaaaaaa #1',
        'this push',
        440,
        fourInputPaths
      )
      expect(fourText).not.toMatch(/\[p-[0-9a-f]{0,15}…/)
      for (const id of fourInputPaths.keys()) {
        expect(fourText).toContain(`[${id}]`)
      }

      const tabCompact = () =>
        compactAttribution({ status: 'unavailable', reason: `err:${'\t'.repeat(34)}tail` })
      const tabPaths = new Map()
      const { text: tabExplain } = planExplanation(
        [extendsPolicy],
        tabCompact,
        'this push',
        440,
        tabPaths
      )
      expect(escapedLength(tabExplain)).toBeLessThanOrEqual(440)
      expect(tabExplain).not.toMatch(/\[p-[0-9a-f]{0,15}…/)
      const tabAttr = renderAttributionSummary([
        {
          file: `dir/${'f'.repeat(160)}.ts`,
          description: `not changed in this push; linted because ${tabExplain}`,
          longPaths: tabPaths
        }
      ])
      const attrRow = tabAttr.split('\n').find((line) => line.startsWith('| <code>p-'))
      const descCell = decodeHtmlEntities(attrRow.split(' | ')[2])
      expect(descCell.length).toBeLessThanOrEqual(500)
      expect(descCell).not.toMatch(/\[p-[0-9a-f]{0,15}…/)

      // 64-bit pathId separates the 40-bit collision pair, and assignPathId disambiguates any synthetic collision.
      const colA = `dir/${'a'.repeat(80)}/1071236/${'z'.repeat(80)}/x.ts`
      const colB = `dir/${'a'.repeat(80)}/1278671/${'z'.repeat(80)}/x.ts`
      expect(pathId(colA)).not.toBe(pathId(colB))
      const synthetic = new Map([[pathId(colB), colA]])
      const disambiguatedRef = formatPathRef(colB, 120, synthetic)
      expect(disambiguatedRef).toContain(`[${pathId(colB)}-2]`)
      expect(synthetic.get(pathId(colB))).toBe(colA)
      expect(synthetic.get(`${pathId(colB)}-2`)).toBe(colB)
      expect(assignPathId(colB, undefined, { existing: synthetic })).toBe(`${pathId(colB)}-2`)

      // Raw-path policy containing `$&` is replaced literally without expansion.
      const dollarPath = `dir/$&/${'d'.repeat(120)}/.oxlintrc.json`
      const dollarRegistry = new Map()
      const why = formatPolicyWhy(
        { dir: `dir/$&/${'d'.repeat(120)}`, paths: [dollarPath], why: `${dollarPath} changed` },
        dollarRegistry
      )
      expect(why).toContain(`[${pathId(dollarPath)}]`)
      expect(why.length).toBeLessThan(100)

      // JSON round-trip preserves referenced policy long paths into Full paths.
      const roundTripped = JSON.parse(JSON.stringify(editedPolicies))
      const summary = summaryFor({ dirs: [longCfgDir, longJsonDir], policies: roundTripped })
      expect(summary).toContain(`| <code>${pathId(longScriptCfg)}</code> |`)
      expect(summary).toContain(`| <code>${pathId(longJsonCfg)}</code> |`)

      // Non-UTF-8 byte sequences `0xFF + "\xff"` and `"\xff" + 0xFF` stay distinct in display and row id.
      // Build the tree with `git mktree -z` so literal backslashes + raw bytes work identically on Windows and POSIX.
      const byteRepo = fixture.makeOrigin()
      const blob = gitOut(byteRepo, ['hash-object', '-w', '--stdin'], 'export const x = 1\n')
      const mktree = (entries) =>
        gitOut(
          byteRepo,
          ['mktree', '-z'],
          Buffer.concat(
            entries.map(([header, name]) =>
              Buffer.concat([Buffer.from(`${header}\t`), name, Buffer.from([0])])
            )
          )
        )
      const baseSha = commitTree(byteRepo, mktree([[`100644 blob ${blob}`, Buffer.from('a.ts')]]))
      const leafTree = mktree([
        [`100644 blob ${blob}`, Buffer.concat([Buffer.from([0xff]), Buffer.from('\\xff.ts')])],
        [
          `100644 blob ${blob}`,
          Buffer.concat([Buffer.from('\\xff'), Buffer.from([0xff]), Buffer.from('.ts')])
        ]
      ])
      const nextSha = commitTree(
        byteRepo,
        mktree([
          [`100644 blob ${blob}`, Buffer.from('a.ts')],
          [`040000 tree ${leafTree}`, Buffer.from('n'.repeat(140))]
        ])
      )
      const { unrepresentable } = await changedPaths(baseSha, nextSha, byteRepo)
      expect(unrepresentable).toHaveLength(2)
      expect(unrepresentable[0].path).not.toBe(unrepresentable[1].path)
      expect(pathId(unrepresentable[0].path, { rawBytes: true })).not.toBe(
        pathId(unrepresentable[1].path, { rawBytes: true })
      )
      expect(pathId('bad\\xff.ts', { rawBytes: true })).not.toBe(pathId('bad\\xff.ts'))
    }
  )

  it('keeps omission counts ahead of long lists, prioritizes unlogged Full paths, and never leaks orphan entries', async () => {
    // 1. Eleven long directories put `(10 of 11 shown; 1 more)` ahead of the directory excerpts.
    const elevenDirs = Array.from({ length: 11 }, (_, i) => `dir-${i}/${'d'.repeat(150)}`)
    const dirSummary = summaryFor({ dirs: elevenDirs })
    const dirCountOffset = dirSummary.indexOf('Planned directories (10 of 11 shown; 1 more):')
    const firstDirOffset = dirSummary.indexOf(pathId(elevenDirs[0]))
    expect(dirCountOffset).toBeGreaterThan(-1)
    expect(firstDirOffset).toBeGreaterThan(dirCountOffset)

    // 2. formatBoundedPathList and policyLine only register admitted items.
    const listRegistry = new Map()
    const files = Array.from({ length: 5 }, (_, i) => `dir/${'x'.repeat(200)}-${i}.ts`)
    const list = formatBoundedPathList(files, {
      maxChars: 250,
      maxCount: 5,
      registry: listRegistry
    })
    expect(list.shown).toBe(2)
    expect([...listRegistry.keys()]).toEqual([pathId(files[0]), pathId(files[1])])

    // 3. Dedicated full-path log budget indexes 300 distinct 1,600-char paths AND summary-only incomplete paths.
    const threeHundred = new Map(
      Array.from({ length: 300 }, (_, i) => {
        const p = `p-${String(i).padStart(3, '0')}/${'q'.repeat(1_580)}.ts`
        return [pathId(p), p]
      })
    )
    const logged300 = new Set()
    await captureStdout(() => {
      const reporter = createReporter({})
      reportLongPaths(threeHundred, new Set(), reporter, logged300)
    })
    expect(logged300.size).toBe(300)

    // 70 paths across 5 incomplete batches: summary displays 50 IDs and onLongPaths indexes all 50 in the log.
    const fiveBatches = Array.from({ length: 5 }, (_, batchIdx) =>
      mkBatch(Array.from({ length: 14 }, (_, i) => `b${batchIdx}/${'u'.repeat(1_580)}-${i}.ts`))
    )
    const batchReported = new Set()
    const batchLogged = new Set()
    const batchBudget = { used: 0, limit: 2 * 1024 * 1024, omitted: 0 }
    await captureStdout(() => {
      const reporter = createReporter({})
      const batchLogPaths = new Map()
      const flush = (paths) =>
        reportLongPaths(paths, batchReported, reporter, batchLogged, batchBudget)
      reportIncomplete(fiveBatches, reporter, batchLogPaths)
      flush(batchLogPaths)
      const summary = summaryFor({
        candidates: 70,
        incomplete: fiveBatches,
        loggedLongPathIds: batchLogged,
        onLongPaths: flush
      })
      expect(summary).not.toContain('not in the step log')
      expect(summary).toContain('the step log lists every remaining full path.')
    })
    expect(batchLogged.size).toBe(50)

    // 4. Shared assignedIds keeps forced-collision IDs identical across lint, attribution, short rows, policy pairs, and lists.
    const collidingDir = `dir/${'k'.repeat(160)}`
    const collidingFile = `dir/${'m'.repeat(160)}/x.ts`
    const sharedIds = new Map([[pathId(collidingFile), collidingDir]])
    const sharedSeen = new Set()
    const lintCollision = summaryFor({
      candidates: 3,
      dirs: [collidingDir],
      linted: 3,
      diagnostics: [diag(collidingFile), diag('a.ts'), diag('b.ts')],
      seenLongPaths: sharedSeen,
      assignedIds: sharedIds
    })
    const expectedSuffixed = `${pathId(collidingFile)}-2`
    expect(lintCollision).toContain(`| <code>${expectedSuffixed}</code> |`)
    // Short failing paths also reserve their row IDs in assignedIds (without entering Full paths).
    expect([sharedIds.get(pathId('a.ts')), sharedIds.get(pathId('b.ts'))]).toEqual(['a.ts', 'b.ts'])
    const shortColSummary = summaryFor({
      candidates: 2,
      linted: 2,
      diagnostics: [diag('a.ts'), diag('b.ts')],
      assignedIds: new Map([[pathId('b.ts'), 'a.ts']])
    })
    expect(shortColSummary).toContain(`| <code>${pathId('b.ts')}-2</code> | <code>b.ts`)
    const attrCollision = renderAttributionSummary(
      [{ file: collidingFile, description: '#1 by @a (aaaaaaaaaa)' }],
      { seenLongPaths: sharedSeen, assignedIds: sharedIds }
    )
    expect(attrCollision).toContain(`| <code>${expectedSuffixed}</code> |`)
    expect(attrCollision).not.toContain(`| <code>${pathId(collidingFile)}</code> |`)

    // Policy span remapping uses recorded spans exclusively (neither literal `[p-...].json` nor omitted 4th inputs rewrite `why`).
    const [baseId, whyPrefix] = [pathId(collidingFile), 'extends 4 changed input(s): ']
    const literalName = `[${baseId}].json`
    const omittedSubstr = `${'a'.repeat(45)}, ${literalName}`
    const remapReg = new Map()
    const remappedWhy = formatPolicyWhy(
      {
        dir: '.',
        paths: [collidingFile, literalName, 'c.json', omittedSubstr],
        why: `${whyPrefix}[${baseId}] ${omittedSubstr} and 1 more`,
        longPaths: [[baseId, collidingFile, whyPrefix.length, whyPrefix.length + baseId.length + 2]]
      },
      remapReg,
      60,
      new Map([[baseId, collidingDir]])
    )
    expect([remappedWhy, remapReg.get(`${baseId}-2`)]).toEqual([
      `${whyPrefix}[${baseId}-2] ${omittedSubstr} and 1 more`,
      collidingFile
    ])

    // Repeated rawBytes calls with one registry return the same ID; distinct UTF-8 vs raw-byte paths stay distinct.
    const sameDisplay = `dir/${'x'.repeat(140)}/bad\\xff.ts`
    const [repeatReg, rawNsReg] = [new Map(), new Map()]
    const rawId = assignPathId(sameDisplay, repeatReg, { rawBytes: true })
    expect(assignPathId(sameDisplay, repeatReg, { rawBytes: true })).toBe(rawId)
    const rawRef = formatPathRef(sameDisplay, 120, rawNsReg, {
      rawBytes: true,
      assignedIds: new Map([[rawId, sameDisplay]])
    })
    expect([rawRef.includes(`[${rawId}-2]`), rawNsReg.get(`${rawId}-2`)]).toEqual([
      true,
      sameDisplay
    ])

    // Planner policy with `longPaths: []` never falls back to raw `policy.dir` replacement even if dir matches text.
    const reasonLikeDir =
      'does not parse as JSON with comments, so its scope must be linted on every push'
    const dirNamedWhy = `bad.json ${reasonLikeDir}`
    expect(
      formatPolicyWhy({ dir: reasonLikeDir, paths: [], why: dirNamedWhy, longPaths: [] })
    ).toBe(dirNamedWhy)

    // Standalone multi-row attribution preserves cited row-extra IDs before file IDs without mutating prose.
    const standaloneAttr = renderAttributionSummary([
      {
        file: collidingFile,
        description: `see ${literalName} [${baseId}]@2x.png [${baseId}].配置`
      },
      {
        file: `dir/${'w'.repeat(160)}/other.ts`,
        description: `caused by [${baseId}]`,
        longPaths: new Map([[baseId, collidingDir]])
      }
    ])
    expect(standaloneAttr).toContain(`| <code>${baseId}-2</code> | <code>&#91;${baseId}-2&#93;`)
    expect(standaloneAttr).toContain(
      `| <code>${baseId}</code> | <code>${markdownText(collidingDir)}</code> |`
    )
    expect(standaloneAttr).toContain(
      markdownText(`see ${literalName} [${baseId}]@2x.png [${baseId}].配置`)
    )
    const pathB = `dir/${'b'.repeat(140)}/b.json`
    const forcedB = pathId(pathB)
    // Registry-only callers never overwrite a pre-seeded collision when `assignedIds` is omitted.
    for (const run of [
      (reg) => pathNotice({ ambiguous: [pathB, collidingDir] }, reg),
      (reg) => formatPolicyWhy({ dir: '.', paths: [pathB], why: `${pathB} changed` }, reg),
      (reg) =>
        planExplanation(
          [{ dir: '.', paths: [pathB], unreadable: [], why: 'changed' }],
          () => 'a',
          'this push',
          440,
          reg
        ),
      (reg) => describeLocation(diag(pathB), reg)
    ]) {
      const reg = new Map([[forcedB, collidingDir]])
      run(reg)
      expect([reg.get(forcedB), reg.get(`${forcedB}-2`)]).toEqual([collidingDir, pathB])
    }

    // Tiny helper bounds: leading-colon escaping, per-path caps < 24, cross-separator escapes, and long rule names.
    const [tinyReg, tinyIds, rejectedIds] = [new Map(), new Map(), new Map()]
    const tinyRef = formatPathRef(':abcdefghijklmno.ts', 10, tinyReg, { assignedIds: tinyIds })
    expect(escapedLength(tinyRef)).toBeLessThanOrEqual(10)
    expect([tinyReg.size, tinyIds.size]).toEqual([0, 0])
    const bounded = (items, opts) => formatBoundedPathList(items, opts)
    expect(
      escapedLength(bounded(['a', 'b'], { maxChars: 3, maxCount: 2, separator: '\t' }).text)
    ).toBeLessThanOrEqual(3)
    expect([
      bounded(['a#', '[b'], { maxChars: 5, maxCount: 2, separator: '#' }).text,
      bounded(['abcdef.ts'], { maxChars: 30, maxCount: 1, maxPathChars: 4 }).text,
      bounded(['abcdef.ts'], { maxChars: 30, maxCount: 1, maxPathChars: 0 }).shown,
      bounded([collidingFile, pathB], {
        maxChars: 60,
        maxCount: 2,
        maxPathChars: 40,
        assignedIds: rejectedIds
      }).shown,
      rejectedIds.size
    ]).toEqual(['a#', 'abc…', 0, 1, 1])
    expect(chunkFullPathForLog('\t\t', 20, 2).join('')).toBe('\\u0009\\u0009')
    for (const rule of [`plugin(${'r'.repeat(120)}-a)`, `plugin(${'r'.repeat(120)}-b)`]) {
      expect(logLine(diag(collidingFile, 1, 1, 'm', { rule }))).toContain(rule)
    }

    // Tiny budgets (20, 44, 63) never exceed maxChars or emit broken `[1 changed input(s)…` stubs.
    expect(
      escapedLength(bounded([collidingFile], { maxChars: 50, maxCount: 1 }).text)
    ).toBeLessThanOrEqual(50)
    const tinyPolicy = [mkPolicy('.', 'a.json')]
    for (const budget of [20, 44, 63]) {
      const tinyExplain = planExplanation(tinyPolicy, () => 'aaaaaaaaaa #1', 'this push', budget)
      expect([tinyExplain.shown.length, escapedLength(tinyExplain.text) <= budget]).toEqual([
        0,
        true
      ])
    }

    // 5. renderLongPathsSummary prioritizes unlogged IDs, scopes omission wording to this table + step log,
    //    and marks only shown entries in seenLongPaths.
    const overLimit = new Map(
      Array.from({ length: 60 }, (_, i) => {
        const p = `over/${String(i).padStart(2, '0')}/${'r'.repeat(2_200)}.ts`
        return [pathId(p), p]
      })
    )
    const [allIds, seen] = [[...overLimit.keys()], new Set()]
    const table = renderLongPathsSummary(overLimit, {
      seenLongPaths: seen,
      loggedLongPathIds: new Set(allIds.slice(0, 55))
    })
    for (const missingId of allIds.slice(55)) {
      expect([table.includes(`| <code>${missingId}</code> |`), seen.has(missingId)]).toEqual([
        true,
        true
      ])
    }
    expect(table).toContain(
      'more full path(s) are omitted from this table; the step log lists them ('
    )
    expect(table).toContain(`truncated to ${MAX_FULL_PATH_CHARS} chars).`)
    expect([table.includes('lists every'), seen.size < 60]).toEqual([false, true])
    const partialTable = renderLongPathsSummary(overLimit, {
      seenLongPaths: new Set(),
      loggedLongPathIds: new Set(allIds.slice(0, 3))
    })
    expect(partialTable).toContain('omitted from this table; the step log lists 3 of them')
    expect(partialTable).toContain('are not in the step log due to the full-path log budget.')
  })
})
