import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'

/** 読めない記録（リモートホストや未保存のセッション）は不明として扱い、送信側で拒否させる */
export async function readResumedSessionModel(
  launch: AcpStructuredLaunch,
  sessionId: string
): Promise<string | undefined> {
  const discovery = launch.spec.modelDiscovery
  const home = launch.accountHome
  if (
    discovery?.kind !== 'session' ||
    !discovery.resumedSessionModel ||
    !home ||
    !('path' in home)
  ) {
    return undefined
  }
  return discovery
    .resumedSessionModel({ accountHomePath: home.path, sessionId })
    .catch(() => undefined)
}
