/** Where the reader left a workspace's files: its open folders, the links found to be folders, and the scroll. */
type FileTreePlace = {
  openFolders: Set<string>
  openedLinks: Set<string>
  scrollTop: number
}

// For as long as the app is open, as Files on iOS does; the listings are cached apart from it.
const places = new Map<string, FileTreePlace>()

export function fileTreePlace(scope: string): FileTreePlace {
  return places.get(scope) ?? { openFolders: new Set(), openedLinks: new Set(), scrollTop: 0 }
}

export function keepFileTreePlace(scope: string, change: Partial<FileTreePlace>): void {
  places.set(scope, { ...fileTreePlace(scope), ...change })
}
