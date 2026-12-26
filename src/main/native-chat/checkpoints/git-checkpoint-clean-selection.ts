/** Split untracked directory candidates into whole removable dirs and individual non-protected files inside mixed LFS dirs in linear time. */
export function selectCleanDirectoryTargets(
  dirCandidates: readonly string[],
  dirFiles: readonly string[],
  protectedFiles: ReadonlySet<string>
): { wholeDirs: string[]; mixedFiles: string[] } {
  if (protectedFiles.size === 0) {
    return { wholeDirs: [...dirCandidates], mixedFiles: [] }
  }
  const protectedAncestorDirs = new Set<string>()
  for (const file of protectedFiles) {
    let slash = file.indexOf('/')
    while (slash !== -1) {
      protectedAncestorDirs.add(file.slice(0, slash + 1))
      slash = file.indexOf('/', slash + 1)
    }
  }
  const wholeDirs: string[] = []
  const mixedDirs = new Set<string>()
  let coversRoot = false
  for (const dir of dirCandidates) {
    const trimmed = dir.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
    if (!trimmed || trimmed === '.') {
      coversRoot = true
      continue
    }
    const normalizedDir = `${trimmed}/`
    if (protectedAncestorDirs.has(normalizedDir)) {
      mixedDirs.add(normalizedDir)
    } else {
      wholeDirs.push(dir)
    }
  }
  const mixedFiles: string[] = []
  if (coversRoot || mixedDirs.size > 0) {
    for (const file of dirFiles) {
      if (protectedFiles.has(file)) {
        continue
      }
      if (coversRoot) {
        mixedFiles.push(file)
        continue
      }
      let slash = file.indexOf('/')
      while (slash !== -1) {
        if (mixedDirs.has(file.slice(0, slash + 1))) {
          mixedFiles.push(file)
          break
        }
        slash = file.indexOf('/', slash + 1)
      }
    }
  }
  return { wholeDirs: coversRoot ? [] : wholeDirs, mixedFiles }
}
