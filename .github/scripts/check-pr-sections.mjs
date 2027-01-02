import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const MAX_BODY_LENGTH = 65_536
const LOC_START = '<!-- orca-pr-loc -->'
const LOC_END = '<!-- /orca-pr-loc -->'

function inlineCodeIndex(line) {
  const runs = []
  const endAt = new Int32Array(line.length)
  const closeAt = new Int32Array(line.length).fill(-1)
  const nextByLength = new Int32Array(line.length + 1).fill(-1)
  for (let i = 0; i < line.length;) {
    if (line[i] !== '`') {
      i += 1
      continue
    }
    const start = i
    while (line[i] === '`') {
      i += 1
    }
    runs.push(start)
    endAt[start] = i
  }
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const start = runs[i]
    const length = endAt[start] - start
    closeAt[start] = nextByLength[length]
    nextByLength[length] = start
  }
  return { endAt, closeAt }
}

function codeLinePrefix(line) {
  let i = 0
  let columns = 0
  while (line[i] === ' ' || line[i] === '\t') {
    columns += line[i] === '\t' ? 4 - (columns % 4) : 1
    i += 1
    if (columns >= 4) {
      return { indented: true }
    }
  }
  const char = line[i]
  if (char !== '`' && char !== '~') {
    return { indented: false }
  }
  const start = i
  while (line[i] === char) {
    i += 1
  }
  return { indented: false, char, length: i - start, tail: line.slice(i) }
}

function* visibleDescriptionLines(body) {
  let hidden
  let fence
  for (const line of body.replace(/\r\n?/g, '\n').split('\n')) {
    const prefix = codeLinePrefix(line)
    if (fence) {
      if (
        !prefix.indented &&
        prefix.char === fence.char &&
        prefix.length >= fence.length &&
        /^[ \t]*$/.test(prefix.tail)
      ) {
        fence = undefined
      }
      continue
    }
    if (!hidden) {
      if (prefix.indented) {
        continue
      }
      if (prefix.length >= 3 && (prefix.char !== '`' || !prefix.tail.includes('`'))) {
        fence = prefix
        continue
      }
    }
    const code = line.includes('`') ? inlineCodeIndex(line) : undefined
    const chunks = []
    for (let i = 0; i < line.length;) {
      if (hidden) {
        const closer = hidden === 'loc' ? LOC_END : '-->'
        if (line.startsWith(closer, i)) {
          i += closer.length
          hidden = undefined
        } else {
          i += 1
        }
      } else if (code && code.endAt[i] > 0) {
        const end = code.closeAt[i] < 0 ? code.endAt[i] : code.endAt[code.closeAt[i]]
        chunks.push(line.slice(i, end))
        i = end
      } else if (line.startsWith(LOC_START, i)) {
        chunks.push(' ')
        i += LOC_START.length
        hidden = 'loc'
      } else if (line.startsWith('<!--', i)) {
        chunks.push(' ')
        i += 4
        hidden = 'comment'
      } else {
        chunks.push(line[i])
        i += 1
      }
    }
    yield chunks.join('')
  }
}

function headingAt(line) {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(line)
  if (!match) {
    return undefined
  }
  let label = (match[2] ?? '').trim()
  let end = label.length
  while (end > 0 && label[end - 1] === '#') {
    end -= 1
  }
  if (end > 0 && end < label.length && /[ \t]/.test(label[end - 1])) {
    label = label.slice(0, end).trimEnd()
  }
  return { level: match[1].length, label }
}

function normalizeAnswerLine(line) {
  const compact = line.trim().replace(/[ \t]/g, '')
  if (/^(?:\*{3,}|_{3,}|-{3,})$/.test(compact)) {
    return ''
  }
  const text = line
    .trim()
    .replace(/^(?:[-+*]|\d+[.)])(?:[ \t]+|$)/, '')
    .replace(/^\[[ xX]\](?:[ \t]+|$)/, '')
  let start = 0
  let end = text.length
  while (start < end) {
    if (/\s/.test(text[start])) {
      start += 1
    } else if (/\s/.test(text[end - 1]) || '.!,;:?…'.includes(text[end - 1])) {
      end -= 1
    } else if (text[start] === text[end - 1] && '*_`'.includes(text[start])) {
      start += 1
      end -= 1
    } else {
      break
    }
  }
  return text.slice(start, end)
}

function checkSection(body, sectionName) {
  const text = body ?? ''
  if (text.length > MAX_BODY_LENGTH) {
    return { ok: false, reason: 'too-large' }
  }
  let level
  const answers = []
  for (const line of visibleDescriptionLines(text)) {
    const heading = headingAt(line)
    if (heading) {
      if (level !== undefined && heading.level <= level) {
        break
      }
      if (level === undefined && heading.label.toLowerCase() === sectionName.toLowerCase()) {
        level = heading.level
      }
    } else if (level !== undefined) {
      const answer = normalizeAnswerLine(line)
      if (answer) {
        answers.push(answer)
      }
    }
  }
  if (level === undefined) {
    return { ok: false, reason: 'missing' }
  }
  const plain = answers.join(' ').replace(/\s+/g, ' ').trim()
  if (!plain) {
    return { ok: false, reason: 'empty' }
  }
  return { ok: true, reason: 'ok', plain, answers }
}

export function checkPerformanceSection(body) {
  const res = checkSection(body, 'performance')
  if (!res.ok) {
    return res
  }
  if (/^none,?\s*because[\s.:…_-]*$/i.test(res.plain)) {
    return { ok: false, reason: 'placeholder' }
  }
  if (res.answers.every((answer) => /^(?:n\/?a|none|no|nothing|tbd|todo|-+)$/i.test(answer))) {
    return { ok: false, reason: 'no-reason' }
  }
  return { ok: true, reason: 'ok' }
}

export function checkProblemSection(body) {
  const res = checkSection(body, 'problem')
  if (!res.ok) {
    return res
  }
  if (res.answers.every((answer) => /^(?:n\/?a|none|no|nothing|tbd|todo|-+)$/i.test(answer))) {
    return { ok: false, reason: 'no-reason' }
  }
  return { ok: true, reason: 'ok' }
}

const PROBLEM_DIAGNOSTICS = {
  missing: 'The PR description has no Problem heading outside code or comments.',
  empty: 'The Problem section has no answer outside code, comments or subheadings.',
  'no-reason': 'Explain the problem; a bare N/A, None or TODO is not an assessment.',
  'too-large': 'The description exceeds this checker’s 65,536 UTF-16 code unit limit.'
}
const PROBLEM_FIX =
  'Use a ## Problem section with a completed answer explaining what goes wrong and for whom. Editing the description runs this check again when workflows are permitted.'

async function github(env, path, method = 'GET') {
  const response = await fetch(
    new URL(
      `/repos/${env.GITHUB_REPOSITORY}${path}`,
      env.GITHUB_API_URL ?? 'https://api.github.com'
    ),
    {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${env.GH_TOKEN}`,
        'User-Agent': 'orca-pr-sections',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      signal: AbortSignal.timeout(10_000)
    }
  )
  if (!response.ok) {
    throw new Error(`${method} ${path} returned HTTP ${response.status}`)
  }
  return response
}

// Reads the live body so a re-run after an edit sees the new text, not the triggering event's snapshot.
async function requireProblem(env) {
  let body
  try {
    body = (await (await github(env, `/pulls/${env.PR_NUMBER}`)).json()).body
  } catch (error) {
    console.log(`::error::Could not read the PR description (${error.message}); re-run this job.`)
    return false
  }
  const result = checkProblemSection(body)
  if (!result.ok) {
    console.log(`::error::${PROBLEM_DIAGNOSTICS[result.reason]} ${PROBLEM_FIX}`)
  }
  return result.ok
}

// Edits never start PR Checks, so re-run its gate when the edit changes the gate's Problem verdict.
async function refreshRequiredCheck(env) {
  const runs = await (
    await github(
      env,
      `/actions/workflows/pr.yml/runs?event=pull_request&head_sha=${env.PR_HEAD_SHA}&per_page=10`
    )
  ).json()
  const run = runs.workflow_runs?.find((candidate) =>
    candidate.display_title?.startsWith(`PR ${env.PR_NUMBER} |`)
  )
  if (!run) {
    return
  }
  const { jobs } = await (
    await github(env, `/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)
  ).json()
  const gate = jobs?.find((job) => job.name === 'PR checks passed')
  const step = gate?.steps?.find((candidate) => candidate.name === 'Require a Problem section')
  // An unfinished gate reads the live body itself.
  if (
    gate?.status !== 'completed' ||
    !step ||
    (step.conclusion === 'success') === checkProblemSection(env.PR_BODY).ok
  ) {
    return
  }
  await github(env, `/actions/jobs/${gate.id}/rerun`, 'POST')
  console.log(`Re-ran “PR checks passed”: ${gate.html_url}`)
}

function main() {
  const action = ['opened', 'edited', 'reopened', 'synchronize'].includes(
    process.env.PR_EVENT_ACTION
  )
    ? process.env.PR_EVENT_ACTION
    : 'pull request'
  const head = /^[a-f\d]{40}$/i.test(process.env.PR_HEAD_SHA ?? '')
    ? process.env.PR_HEAD_SHA
    : 'unknown'
  const snapshot =
    'This advisory result checks the event’s body snapshot. Review the current answer after automated body updates finish; a green result does not assess the reasoning.'

  let allOk = true

  // Performance Section
  const perfResult = checkPerformanceSection(process.env.PR_BODY)
  const perfDiagnostics = {
    missing: 'The PR description has no Performance heading outside code or comments.',
    empty: 'The Performance section has no answer outside code, comments or subheadings.',
    placeholder: 'Finish the Performance section’s “None, because” sentence with a reason.',
    'no-reason': 'Explain the performance impact; a bare N/A, None or TODO is not an assessment.',
    'too-large': 'The description exceeds this checker’s 65,536 UTF-16 code unit limit.'
  }
  const perfFix =
    'Use a ## Performance section with a completed answer, such as None, because <reason>. Editing the description runs this check again when workflows are permitted.'
  const perfMessage = perfResult.ok
    ? 'The event snapshot has a completed Performance answer.'
    : perfDiagnostics[perfResult.reason]

  if (!perfResult.ok) {
    console.log(`::error::${perfMessage} ${perfFix}`)
    allOk = false
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Performance section\n\n${perfMessage}\n\n${perfResult.ok ? '' : `${perfFix}\n\n`}${snapshot}\n\nEvent: ${action}; head: ${head}.\n`
    )
  }

  // Problem Section
  const probResult = checkProblemSection(process.env.PR_BODY)
  const probMessage = probResult.ok
    ? 'The event snapshot has a completed Problem answer.'
    : PROBLEM_DIAGNOSTICS[probResult.reason]

  if (!probResult.ok) {
    console.log(`::error::${probMessage} ${PROBLEM_FIX}`)
    allOk = false
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Problem section\n\n${probMessage}\n\n${probResult.ok ? '' : `${PROBLEM_FIX}\n\n`}${snapshot}\n\nEvent: ${action}; head: ${head}.\n`
    )
  }

  process.exitCode = allOk ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--require-problem') {
    process.exitCode = (await requireProblem(process.env)) ? 0 : 1
  } else if (process.argv[2] === '--refresh-required-check') {
    await refreshRequiredCheck(process.env).catch((error) => {
      console.log(
        `::warning::Could not re-run “PR checks passed” (${error.message}); re-run it once its PR Checks run finishes.`
      )
    })
  } else {
    main()
  }
}
