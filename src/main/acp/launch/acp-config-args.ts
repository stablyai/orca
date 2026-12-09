import { join } from 'node:path'
import type { AcpStructuredLaunch } from './acp-structured-launch-resolution'

export type AcpPrepareConfigArgs = (input: {
  env: Readonly<Record<string, string>>
  dataDirectory: string
}) => Promise<{ args: string[]; release: () => Promise<void> } | undefined>

export async function applyAcpConfigArgs(
  launch: AcpStructuredLaunch,
  dataDirectory: string,
  assertCurrent: () => void,
  onError: (error: unknown) => never
): Promise<AcpStructuredLaunch> {
  const prepare = launch.spec.prepareConfigArgs
  if (!prepare || launch.kept === 'only' || launch.allowUserOverrides === false) {
    return launch
  }
  let config: Awaited<ReturnType<AcpPrepareConfigArgs>>
  try {
    assertCurrent()
    config = await prepare({
      env: launch.env,
      dataDirectory: join(dataDirectory, 'acp-config')
    })
    assertCurrent()
    if (!config) {
      return launch
    }
    const { args, release } = config
    return {
      ...launch,
      args: [...launch.args, ...args],
      release: async () => {
        try {
          await launch.release?.()
        } finally {
          await release()
        }
      }
    }
  } catch (error) {
    await config?.release().catch(() => undefined)
    await launch.release?.().catch(() => undefined)
    assertCurrent()
    return launch.kept ? { ...launch, kept: 'only' } : onError(error)
  }
}
