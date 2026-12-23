import { expect, it } from 'vitest'
import { resolveWindowsForegroundIdentity } from './agent-process'

const pi = {
  pid: 20,
  ppid: 10,
  depth: 1,
  name: 'node.exe',
  command: 'node C:/npm/node_modules/@earendil-works/pi-coding-agent/dist/cli.js'
}
const bash = { pid: 30, ppid: 20, depth: 2, name: 'bash.exe', command: 'bash.exe -c update' }

it.each(['claude', 'codex'])('keeps Pi as the Windows exit anchor while bash runs %s', (agent) => {
  const child = {
    pid: 40,
    ppid: 30,
    depth: 3,
    name: `${agent}.exe`,
    command: `${agent}.exe update C:/work/project`
  }
  const resolve = (rows: (typeof pi)[]) =>
    resolveWindowsForegroundIdentity(rows, 'pwsh.exe', ['C:/work/project'])

  expect(resolveWindowsForegroundIdentity([pi, bash, child], 'bash.exe', undefined)).toEqual({
    processName: 'pi',
    processId: 20
  })
  expect(resolve([child, bash, pi])).toEqual({ processName: 'pi', processId: 20 })
  expect(resolve([pi, bash])).toEqual({ processName: 'pi', processId: 20 })
  const directChild = { ...child, ppid: 20, depth: 2 }
  expect(resolve([pi, directChild])).toEqual({ processName: agent, processId: 40 })
})
