import { stat } from 'node:fs/promises'
import path from 'node:path'
import { PendingDeepLinkState } from './skill-share-deep-link-state'

// A bare directory argument could be another flag's value, so opened folders are named explicitly.
const OPEN_FOLDER_ARG = '--orca-open-folder='

function openFolderFromArguments(argv: readonly string[]): string | null {
  const folderPath = argv
    .find((argument) => argument.startsWith(OPEN_FOLDER_ARG))
    ?.slice(OPEN_FOLDER_ARG.length)
  return folderPath && path.isAbsolute(folderPath) ? folderPath : null
}

/** The launch argument for a folder macOS handed over, or null when the path is not a folder. */
export async function openFolderArgument(openedPath: string): Promise<string | null> {
  const stats = await stat(openedPath).catch(() => null)
  return stats?.isDirectory() ? `${OPEN_FOLDER_ARG}${openedPath}` : null
}

export class OsOpenedFolderState extends PendingDeepLinkState {
  constructor(now?: () => number) {
    super(openFolderFromArguments, now)
  }

  /** The pending folder as launch arguments for another instance. */
  drainArguments(): string[] {
    const folderPath = this.consume()
    return folderPath ? [`${OPEN_FOLDER_ARG}${folderPath}`] : []
  }
}
