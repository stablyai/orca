import { describe, expect, it } from 'vitest'
import { windowsServeTaskProcesses } from './serve-service-windows-stop'

const SCRIPT = 'C:\\Users\\test\\AppData\\Roaming\\orca\\serve-service\\OrcaServe.cmd'
const APP = 'C:\\Users\\test\\AppData\\Local\\Programs\\Orca'
const LAUNCHER = `"${APP}\\resources\\bin\\orca.exe" serve --supervise --no-pairing`

const rows = [
  { pid: 9, ppid: 1, name: 'conhost.exe', command: `conhost.exe --headless "${SCRIPT}"` },
  { pid: 10, ppid: 9, name: 'cmd.exe', command: `C:\\Windows\\system32\\cmd.exe /c ""${SCRIPT}""` },
  { pid: 11, ppid: 10, name: 'orca.exe', command: LAUNCHER },
  {
    pid: 12,
    ppid: 11,
    name: 'Orca.exe',
    command: `"${APP}\\Orca.exe" "${APP}\\resources\\app.asar.unpacked\\out\\cli\\index.js" serve --supervise --no-pairing`
  },
  { pid: 13, ppid: 12, name: 'node.exe', command: 'node.exe orcad-server.js --port 6768' },
  { pid: 14, ppid: 13, name: 'Orca.exe', command: 'Orca.exe daemon-entry.js' },
  {
    pid: 20,
    ppid: 1,
    name: 'cmd.exe',
    command: 'cmd.exe /c "D:\\other\\serve-service\\OrcaServe-0a1b2c3d.cmd"'
  },
  { pid: 21, ppid: 20, name: 'orca.exe', command: LAUNCHER },
  { pid: 30, ppid: 1, name: 'cmd.exe', command: `cmd.exe /c type "${SCRIPT}"` }
]

describe('windowsServeTaskProcesses', () => {
  it("takes the task's script, launcher, supervisor and server, parents first, not the terminal daemon, another profile's task or a shell that only names the script", () => {
    expect(windowsServeTaskProcesses(rows, SCRIPT, 13)).toEqual({
      task: [10, 11, 12, 13],
      orphaned: []
    })
  })

  it('only asks, never ends, what nothing but the runtime metadata ties to the task', () => {
    expect(
      windowsServeTaskProcesses(
        rows.filter((row) => row.pid !== 10),
        SCRIPT,
        13
      )
    ).toEqual({ task: [], orphaned: [11, 12, 13] })
  })

  it("leaves the profile's server when no supervisor started it", () => {
    expect(
      windowsServeTaskProcesses(
        rows.filter((row) => row.pid !== 10 && row.pid !== 12),
        SCRIPT,
        13
      )
    ).toEqual({ task: [], orphaned: [] })
  })
})
