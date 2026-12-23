// What an agent finds as `gh`: it only asks Quibo, and holds no credential.
import { readFileSync } from 'node:fs'

const HELP = `This is Quibo's own gh. It works on this session's branch and pull request only:
  gh push
  gh pr create --title <text> (--body <text> | --body-file <file>)
  gh pr view
  gh pr edit [--title <text>] [--body <text> | --body-file <file>]
  gh pr comment (--body <text> | --body-file <file>)
  gh pr checks
  gh issue view <number>`

const OPTIONS = {
  '-t': 'title',
  '--title': 'title',
  '-b': 'body',
  '--body': 'body',
  '-F': 'file',
  '--body-file': 'file'
}

function stop(message, code = 1) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

/** Anything not listed ends here, so an ignored option never changes what was meant. */
function read(args) {
  const values = {}
  const rest = []
  for (let index = 0; index < args.length; index += 1) {
    const [, long, joined] = /^(--[a-z-]+)=([\s\S]*)$/.exec(args[index]) ?? []
    const option = OPTIONS[long ?? args[index]]
    if (option) {
      values[option] = joined ?? args[(index += 1)]
      if (values[option] === undefined) {
        stop(`${args[index - 1]} needs a value.\n\n${HELP}`)
      }
    } else if (args[index].startsWith('-')) {
      stop(`Quibo does not know ${long ?? args[index]}.\n\n${HELP}`)
    } else {
      rest.push(args[index])
    }
  }
  if (values.file !== undefined) {
    values.body = readFileSync(values.file === '-' ? 0 : values.file, 'utf8')
  }
  return { title: values.title, body: values.body, rest }
}

function operationOf(args) {
  if (args[0] === 'push' && args.length === 1) {
    return { kind: 'push' }
  }
  const command = args.slice(0, 2).join(' ')
  const { title, body, rest } = read(args.slice(2))
  if (command === 'issue view' && /^#?\d+$/.test(rest[0] ?? '') && rest.length === 1) {
    return { kind: 'issue-view', number: Number(rest[0].replace('#', '')) }
  }
  const kind = { create: 'open', view: 'view', edit: 'edit', comment: 'comment', checks: 'checks' }[
    args[1]
  ]
  // A number would be ignored, and the agent would think it reached another pull request.
  if (args[0] !== 'pr' || !kind || rest.length > 0) {
    stop(`Quibo does not do this for an agent.\n\n${HELP}`)
  }
  return { kind: `pr-${kind}`, title, body: kind === 'open' ? (body ?? '') : body }
}

const { QUIBO_BROKER_URL: url, QUIBO_SESSION_TOKEN: token } = process.env
const args = process.argv.slice(2)
if (args.length === 0 || args.includes('--help')) {
  process.stdout.write(`${HELP}\n`)
  process.exit(0)
}
const operation = operationOf(args)
if (!url || !token) {
  stop(
    'This session can no longer ask Quibo for GitHub operations. Ask a person to start it again.'
  )
}
try {
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(operation)
  })
  const answer = await response.json()
  if (!response.ok) {
    stop(answer.error?.message ?? 'Quibo refused this.')
  }
  const text = answer.output.trim()
  ;(answer.ok ? process.stdout : process.stderr).write(text ? `${text}\n` : '')
  process.exitCode = answer.ok ? 0 : 1
} catch {
  stop('The Quibo engine did not answer.')
}
