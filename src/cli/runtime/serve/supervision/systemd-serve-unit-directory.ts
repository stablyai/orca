import { isAbsolute, join, normalize } from 'node:path'
import { z } from 'zod'
import type { ServeServiceRun } from '../../../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'

function readUnitPaths(output: string): string[] {
  let reply: unknown
  try {
    reply = JSON.parse(output)
  } catch {
    return []
  }
  const parsed = z.object({ type: z.literal('as'), data: z.array(z.string()) }).safeParse(reply)
  return parsed.success ? parsed.data.data : []
}

export async function resolveSystemdServeUnitDirectory(
  homeDir: string,
  runtimeDir: string | undefined,
  run: ServeServiceRun
): Promise<string> {
  const manager = 'org.freedesktop.systemd1'
  const result = await run('busctl', [
    '--user',
    '--json=short',
    'get-property',
    manager,
    '/org/freedesktop/systemd1',
    `${manager}.Manager`,
    'UnitPath'
  ])
  if (result.code === 0) {
    const paths = readUnitPaths(result.out)
    const runtimeControl = runtimeDir && join(runtimeDir, 'systemd', 'user.control')
    // The persistent control path precedes the runtime control path in UnitPath.
    const control = paths.find(
      (path) =>
        isAbsolute(path) &&
        path.endsWith('/systemd/user.control') &&
        !normalize(path).startsWith('/run/') &&
        normalize(path) !== runtimeControl &&
        paths.includes(path.slice(0, -'.control'.length))
    )
    if (control) {
      return control.slice(0, -'.control'.length)
    }
  }
  return join(homeDir, '.config', 'systemd', 'user')
}
