import { useState } from 'react'

const COMPACT_FOLDERS_KEY = 'orca.explorer.compactFolders'

function readCompactFolders(): boolean {
  try {
    return localStorage.getItem(COMPACT_FOLDERS_KEY) !== 'false'
  } catch {
    return true
  }
}

export function useCompactFolders(): [boolean, (checked: boolean) => void] {
  const [compactFolders, setCompactFolders] = useState(readCompactFolders)
  const handleCompactFoldersChange = (checked: boolean): void => {
    setCompactFolders(checked)
    try {
      localStorage.setItem(COMPACT_FOLDERS_KEY, String(checked))
    } catch {
      // Keep the current choice when browser storage is unavailable.
    }
  }
  return [compactFolders, handleCompactFoldersChange]
}
