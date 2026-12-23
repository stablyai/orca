import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { delimiter, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { terminateProcessTree } from '../../../../config/scripts/development/launch/dev-launcher-shutdown.mjs'

const checkout = resolve(import.meta.dirname, '../../../..')
const pnpm = join(checkout, '.tmp', 'team-pnpm-12.18.0', 'node_modules', 'pnpm', 'pnpm.exe')

export function desktopEnv(env, ownerId, ids) {
  return {
    ...env,
    ORCA_DEV_USER_DATA_PATH: join(env.APPDATA, 'orca-dev-team'),
    ORCA_DEV_INSTANCE_LABEL: 'Orca Team',
    ORCA_TEAM_URL: 'http://127.0.0.1:8787',
    ORCA_TEAM_MEMBER_ID: ownerId,
    ...(ids.length
      ? { ORCA_TEAM_HOST_ID: 'windows-team-local', ORCA_TEAM_BOT_IDS: ids.join(',') }
      : {})
  }
}

function cleanEnvironment() {
  for (const key of Object.keys(process.env)) {
    if (
      /^(?:ORCA_(?!BACKGROUND_LAUNCH$)|TEAM_|PG|DATABASE_URL$|REMOTE_DEBUGGING_PORT$|ELECTRON_RUN_AS_NODE$)/i.test(
        key
      )
    ) {
      delete process.env[key]
    }
  }
  process.env.PATH = [dirname(pnpm), join(dirname(pnpm), '..', '.bin'), process.env.PATH].join(
    delimiter
  )
}

async function runPnpm(args, signal, env = process.env) {
  signal.throwIfAborted()
  const child = spawn(pnpm, args, { cwd: checkout, env, stdio: 'inherit' })
  function interrupt() {
    if (child.exitCode === null && child.signalCode === null)
      terminateProcessTree(child.pid, 'SIGTERM')
  }
  signal.addEventListener('abort', interrupt, { once: true })
  try {
    const [code] = await once(child, 'exit')
    if (code !== 0 && !signal.aborted)
      throw new Error(`pnpm ${args.join(' ')} 退出码 ${code}，请查看上方日志。`)
  } finally {
    signal.removeEventListener('abort', interrupt)
  }
}

async function ensureDependencies(signal) {
  const stamp = join(checkout, '.tmp', 'team-windows-install')
  const hash = createHash('sha256').update(process.version)
  for (const path of [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'cloud/package.json',
    'cloud/pnpm-lock.yaml',
    'cloud/pnpm-workspace.yaml',
    'cloud/apps/team/package.json'
  ]) {
    hash.update(await readFile(join(checkout, path)))
  }
  const fingerprint = hash.digest('hex')
  const pgTool = 'cloud/apps/team/node_modules/@embedded-postgres/windows-x64/native/bin/pg_ctl.exe'
  const ready = [
    'node_modules/electron/dist/electron.exe',
    'node_modules/bun/package.json',
    'cloud/apps/team/node_modules/tsx',
    'cloud/apps/team/node_modules/pg',
    pgTool
  ]
  if (
    ready.every((path) => existsSync(join(checkout, path))) &&
    (await readFile(stamp, 'utf8').catch(() => '')) === fingerprint
  )
    return
  console.log('首次安装或依赖已更新。请等待 Electron 下载和原生模块编译完成。')
  try {
    await runPnpm(['install', '--frozen-lockfile'], signal)
    await runPnpm(
      ['-C', 'cloud', '--filter', '@orca-cloud/team', 'install', '--frozen-lockfile'],
      signal
    )
    signal.throwIfAborted()
    if (!existsSync(join(checkout, pgTool)))
      throw new Error('缺少 PostgreSQL。请检查 pnpm 的可选依赖设置。')
    await writeFile(stamp, fingerprint)
  } catch (error) {
    console.error(
      '请检查网络、Python 3、Visual Studio Build Tools 的“使用 C++ 的桌面开发”及 Windows SDK。'
    )
    throw error
  }
}

function pending(_request, response) {
  response.writeHead(503, { Connection: 'close' }).end('Starting Orca Team')
}

export async function withTeamPorts(run) {
  const clients = createServer()
  const runner = createServer()
  try {
    for (const [server, port] of [
      [clients, 8787],
      [runner, 8788]
    ]) {
      server.on('request', pending)
      server.listen({ host: '127.0.0.1', port, exclusive: true })
      await once(server, 'listening').catch((error) => {
        throw new Error(
          `端口 ${port} 不可用（${error.code}）。请检查是否已启动团队版。不会关闭其他程序。`
        )
      })
    }
    await run({
      clients,
      runner,
      ready() {
        clients.off('request', pending)
        runner.off('request', pending)
      }
    })
  } finally {
    for (const server of [clients, runner]) {
      server.close()
      server.closeAllConnections()
    }
  }
}

async function start(signal) {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || !process.env.APPDATA) {
    throw new Error('请在 Windows x64 中运行 cloud\\Start-Orca-Team.cmd。')
  }
  cleanEnvironment()
  const root = join(process.env.LOCALAPPDATA, 'OrcaTeam')
  await mkdir(root, { recursive: true })
  const config = join(root, 'bot-ids.txt')
  if (!existsSync(config)) await writeFile(config, '', { flag: 'wx' })
  const ids = (await readFile(config, 'utf8'))
    .trim()
    .split(/[,\s]+/)
    .filter(Boolean)
  if (ids.length > 200 || ids.some((id) => id.length > 128) || new Set(ids).size !== ids.length) {
    throw new Error(`请检查 ${config}，只填不重复的本地 Bot ID。`)
  }
  await withTeamPorts(async (ports) => {
    console.log('[1/4] 检查 Orca 开发依赖')
    await ensureDependencies(signal)
    signal.throwIfAborted()
    console.log('[2/4] 启动独立 PostgreSQL 17')
    const { localPostgres } = await import('./local-postgres.mjs')
    const database = await localPostgres(root, await import('@embedded-postgres/windows-x64'))
    try {
      console.log('[3/4] 启动本机团队服务和模拟 Agent')
      const { register } = await import('tsx/esm/api')
      register()
      const cjs = await import('tsx/cjs/api')
      cjs.register()
      const { runLocalTeam } = await import('./local-team.mjs')
      await runLocalTeam({
        ...ports,
        pool: database.pool,
        signal,
        async openDesktop(ownerId) {
          const env = desktopEnv(process.env, ownerId, ids)
          console.log('[4/4] 启动 Orca Team', env.ORCA_DEV_USER_DATA_PATH)
          console.log('打开 Bots → 团队协作 → 我的会话 → 支付联调（模拟）。')
          console.log(`真实 Bot 白名单：${ids.length} 个。配置文件 ${config}`)
          console.log('请保留此窗口。退出开发版或按 Ctrl+C 可停止本次服务。')
          await runPnpm(['dev'], signal, env)
        }
      })
    } finally {
      console.log('正在关闭本机团队服务和数据库，保留测试记录。')
      await database.close()
    }
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const controller = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    process.on(name, () => controller.abort())
  }
  start(controller.signal).catch((error) => {
    if (controller.signal.aborted && error.name === 'AbortError') return
    console.error(error.message)
    process.exitCode = 1
  })
}
