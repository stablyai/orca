import { execFile } from 'node:child_process'
import { createServer } from 'node:http'

const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html')
  res.end(`<title>QA-VIEW</title><h1>QA-VIEW served by ${process.platform} pid ${process.pid}</h1>`)
})
const listening = new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})

// `cli` replaces the installed command in a development build, e.g. ["node", "<repo>/out/cli/index.js"]
function orca(args, cli) {
  const [file, ...first] = cli ?? [process.env.ORCA_CLI_COMMAND ?? 'orca']
  return new Promise((resolve) =>
    execFile(file, [...first, ...args], { timeout: 60000, windowsHide: true }, (error, stdout, stderr) =>
      resolve({ args, code: error ? (error.code ?? String(error)) : 0, stdout: stdout.trim(), stderr: stderr.trim() })
    )
  )
}

async function open({ worktree, cli } = {}) {
  const url = `http://127.0.0.1:${await listening}/`
  return orca(['browser', 'tab', 'create', '--url', url, ...(worktree ? ['--worktree', worktree] : []), '--json'], cli)
}

async function self() {
  const url = `http://127.0.0.1:${await listening}/`
  return fetch(url, { signal: AbortSignal.timeout(5000) }).then((r) => `HTTP ${r.status}`, String)
}

export default async function activate(orcaApi) {
  const port = await listening
  orcaApi.log(`listening on 127.0.0.1:${port}, pid ${process.pid}`)
  orcaApi.panels.handle('state', async () => ({
    port,
    pid: process.pid,
    program: process.execPath,
    cliCommand: process.env.ORCA_CLI_COMMAND ?? null,
    self: await self(),
    focused: await orcaApi.host.call('workspace.readContext', {}),
    workspaces: (await orcaApi.host.call('workspace.list', {})).workspaces
  }))
  orcaApi.panels.handle('open', (input) => open(input ?? {}))
  orcaApi.commands.register('open-view', async () => {
    const focused = await orcaApi.host.call('workspace.readContext', {})
    const answer = await open({ worktree: focused?.workspaceId })
    orcaApi.log(JSON.stringify(answer))
    return answer.code === 0 ? 'opened' : answer.stdout
  })
}

export const deactivate = () => server.close()
