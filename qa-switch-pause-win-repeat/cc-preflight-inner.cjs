const cp = require('child_process')
const root = process.env.QA_ROOT
const h = process.env.ORCA_E2E_QA_HOME
const bin = (h + '\\bin').toLowerCase()
const req = require('module').createRequire(root + '\\x.js')
const wt = require('worker_threads')

;(async () => {
  // 1. what Orca itself resolves
  const lib = req(root + '\\qa-fixture.cjs')
  for (const [n, v] of [
    ['codex', await lib.resolveCodexCommandAsync()],
    ['claude', lib.resolveClaudeCommand()]
  ]) {
    if (!v.toLowerCase().startsWith(bin)) {
      console.log('RESOLVED OUTSIDE', n, v)
      process.exit(3)
    }
  }
  // 2. with machine and user registry PATH prepended, the start hook still picks the stand-in
  const reg = (k) => {
    const r = cp.spawnSync('C:\\Windows\\System32\\reg.exe', ['query', k, '/v', 'Path'], { encoding: 'utf8' })
    return ((r.stdout || '').match(/REG_\w+\s+(.*)/) || [])[1]?.trim() || ''
  }
  const real = reg('HKCU\\Environment') + ';' + reg('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')
  console.log('registry PATH entries tried in front:', real.split(';').filter(Boolean).length)
  const run = (f, a, env) =>
    new Promise((r) => {
      const c = cp.spawn(f, a, { env, windowsHide: true, stdio: 'ignore' })
      c.on('error', (e) => r(e.code))
      c.on('exit', r)
    })
  const env = { ...process.env, Path: real + ';' + process.env.Path }
  delete env.ELECTRON_RUN_AS_NODE
  const names = process.env.QA_AGENTS.split(' ')
  for (let i = 0; i < names.length; i += 8) {
    await Promise.all(names.slice(i, i + 8).map((n) => run('C:\\Windows\\System32\\cmd.exe', ['/d', '/c', n, '--version'], env)))
  }
  // 3. the login shell
  for (const n of ['agy', 'claude', 'codex']) {
    await run(
      'C:\\Program Files\\Git\\bin\\bash.exe',
      ['-l', '-c', 'case "$(command -v ' + n + ')" in "$HOME"/bin/*|*/bin/' + n + ') ' + n + ' --version;; *) exit 4;; esac'],
      env
    )
  }
  // 4. a user-folder agent path and a credential program are refused
  console.log(
    'user-folder agy path:',
    await run('C:\\Users\\example\\AppData\\Local\\agy\\bin\\agy.exe', ['--version'], env),
    'cmdkey:',
    await run('C:\\Windows\\System32\\cmdkey.exe', ['/list'], env)
  )
  // 5. credential reads answer nothing here and in a worker
  process.env.QA_SEC = req.resolve('@orca/windows-security')
  const sec = req('@orca/windows-security')
  sec.hasNativeExport('readGenericCredential')
  if (sec.readGenericCredential('gemini:antigravity') !== null) process.exit(5)
  const w = await new Promise((r) =>
    new wt.Worker(
      "const m=require(process.env.QA_SEC);m.hasNativeExport('readGenericCredential');process.exit(m.readGenericCredential('gemini:antigravity')===null?0:5)",
      { eval: true }
    )
      .on('exit', r)
      .on('error', (e) => r(String(e)))
  )
  console.log('worker credential read answers nothing:', w === 0)
  if (w !== 0) process.exit(6)
  try {
    const R = req('@orca/windows-registry')
    const v = R.getRegistryKey(R.HK.CU, 'Environment')
    console.log('user registry PATH seen by Orca:', v && v.Path ? 'VISIBLE' : 'none')
  } catch (e) {
    console.log('registry module', e.message.slice(0, 90))
  }
  process.exit(0)
})().catch((e) => {
  console.log(e.stack.slice(0, 500))
  process.exit(2)
})
