// Run with Node 24 on the automation host. Only a new signal exits zero.
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { dirname, isAbsolute } from 'node:path'

const [, , host, project, file, mode] = process.argv
const terminal = new Set(['success', 'failed', 'canceled', 'skipped'])

function api(path, paginate = false) {
  const args = ['api', '--hostname', host, `projects/${project}/${path}`]
  if (paginate) {
    args.push('--paginate', '--output', 'json')
  }
  const rows = JSON.parse(
    execFileSync('glab', args, {
      cwd: dirname(file),
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
  )
  if (!Array.isArray(rows)) {
    throw new Error('Expected a GitLab list')
  }
  return rows
}

function id(n) {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error('Invalid GitLab ID')
  }
  return n
}

function snapshot() {
  const signals = new Set()
  const pipelines = api('pipelines?order_by=updated_at&sort=desc&per_page=100')
  for (const pipeline of pipelines) {
    if (terminal.has(pipeline.status)) {
      signals.add(`pipeline ${id(pipeline.id)} ${pipeline.status}`)
    }
  }
  const mrs = api('merge_requests?state=opened&per_page=100', true)
  for (const mr of mrs) {
    const prefix = `MR !${id(mr.iid)}`
    signals.add(`${prefix} open`)
    if (mr.has_conflicts || mr.detailed_merge_status === 'conflict') {
      signals.add(`${prefix} conflict`)
    }
    if (mr.reviewers?.length) {
      for (const review of api(`merge_requests/${mr.iid}/reviewers`)) {
        if (review.state === 'requested_changes') {
          signals.add(`${prefix} changes requested by reviewer ${id(review.user.id)}`)
        }
      }
    } else if (mr.detailed_merge_status === 'requested_changes') {
      signals.add(`${prefix} changes requested`)
    }
  }
  return [...signals]
}

function check() {
  if (
    !/^[a-z0-9][a-z0-9.-]*$/i.test(host ?? '') ||
    !/^[1-9]\d*$/.test(project ?? '') ||
    !file ||
    !isAbsolute(file) ||
    (mode && mode !== '--last')
  ) {
    console.error('Usage: node check.mjs HOST PROJECT_ID ABSOLUTE_DB_PATH [--last]')
    return 2
  }
  const db = new DatabaseSync(file, { readOnly: mode === '--last' })
  try {
    if (!mode) {
      db.exec('BEGIN IMMEDIATE')
      db.exec('CREATE TABLE IF NOT EXISTS watch (host TEXT, project TEXT, signals TEXT, last TEXT)')
    }
    const old = db.prepare('SELECT * FROM watch').get()
    if (old && (old.host !== host || old.project !== project)) {
      console.error('Use a separate database for each GitLab host and project')
      return 2
    }
    if (mode) {
      console.log(old?.last ?? '[]')
      return 0
    }
    const current = snapshot()
    const prior = new Set(old ? JSON.parse(old.signals) : current)
    const events = current.filter((signal) => !prior.has(signal))
    const last = events.length ? JSON.stringify(events) : (old?.last ?? '[]')
    db.exec('DELETE FROM watch')
    db.prepare('INSERT INTO watch VALUES (?,?,?,?)').run(
      host,
      project,
      JSON.stringify(current),
      last
    )
    db.exec('COMMIT')
    console.log(old ? JSON.stringify(events) : 'Baseline recorded')
    return events.length ? 0 : 1
  } finally {
    db.close()
  }
}

try {
  process.exitCode = check()
} catch {
  console.error(
    'GitLab precheck failed. Check glab authentication, API access and the local database.'
  )
  process.exitCode = 2
}
