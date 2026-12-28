// loaded with --preload into the Bun stand-in: starts one idle child, as the server starts its terminal daemon. QA_CHILD is a JSON file {file, args}
const { spawn } = require('node:child_process'), fs = require('node:fs')
const { file, args, ipc, env, cwd } = JSON.parse(fs.readFileSync(process.env.QA_CHILD, 'utf8')), note = (s) => fs.appendFileSync(process.env.QA_CHILD + '.log', s + '\n')
const child = spawn(file, args, { detached: true, stdio: ipc ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore', cwd: cwd ?? '/home/u', env: { HOME: process.env.HOME, PATH: process.env.PATH, ...env } })
note('child ' + child.pid)
child.on('exit', (c, s) => note(`child ended ${c} ${s}`))
if (ipc) child.on('message', (m) => { note('child said ' + (m && m.type)); try { child.disconnect() } catch {} })
child.unref()
