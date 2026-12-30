const STORAGE_KEY = 'orca.add-repo.clone-parent-folder'

/** The folder last picked for a clone on this computer, or '' when there is none. */
export function readCloneParentFolder(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

export function rememberCloneParentFolder(folder: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, folder)
  } catch {
    // Without storage the field falls back to the workspace default.
  }
}
