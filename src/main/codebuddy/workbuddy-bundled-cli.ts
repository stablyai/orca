// The CodeBuddy CLI that ships inside Tencent's WorkBuddy desktop app on macOS.

import { join } from 'node:path'

const WORKBUDDY_MACOS_APP_NAMES = ['WorkBuddy.app', 'WorkBuddy AI.app'] as const
const WORKBUDDY_BUNDLED_CODEBUDDY_PATTERN =
  /(?:^|\/)WorkBuddy(?: AI)?\.app\/Contents\/Resources\/app\.asar\.unpacked\/cli\/bin\/codebuddy$/i

export function workBuddyBundledCliDirectories({ homePath }: { homePath: string }): string[] {
  if (process.platform !== 'darwin') {
    return []
  }
  return WORKBUDDY_MACOS_APP_NAMES.flatMap((appName) =>
    ['/Applications', join(homePath, 'Applications')].map((applications) =>
      join(applications, appName, 'Contents', 'Resources', 'app.asar.unpacked', 'cli', 'bin')
    )
  )
}

export function isWorkBuddyBundledCodebuddyCommand(command: string): boolean {
  return WORKBUDDY_BUNDLED_CODEBUDDY_PATTERN.test(command.replaceAll('\\', '/'))
}

export function workBuddyDownloadUrl(command: string): string {
  return /WorkBuddy AI\.app\//i.test(command.replaceAll('\\', '/'))
    ? 'https://www.workbuddy.ai/'
    : 'https://www.workbuddy.cn/'
}
