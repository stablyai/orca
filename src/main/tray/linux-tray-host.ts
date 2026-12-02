import { runProcess } from '@orca/process-host'

export async function isLinuxTrayHostRegistered(): Promise<boolean> {
  if (process.platform !== 'linux') {
    return false
  }
  try {
    const result = await runProcess({
      program: 'gdbus',
      args: [
        'call',
        '--session',
        '--dest',
        'org.kde.StatusNotifierWatcher',
        '--object-path',
        '/StatusNotifierWatcher',
        '--method',
        'org.freedesktop.DBus.Properties.Get',
        'org.kde.StatusNotifierWatcher',
        'IsStatusNotifierHostRegistered'
      ],
      timeoutMs: 1500,
      maxOutputBytes: 4096
    })
    return !result.timedOut && result.code === 0 && result.stdout.trim() === '(<true>,)'
  } catch {
    // 无法确认宿主时保留任务栏恢复入口。
    return false
  }
}
