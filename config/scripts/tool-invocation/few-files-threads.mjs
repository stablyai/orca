const FEW_FILES = 40

/** For oxlint and oxfmt: a thread per core costs more CPU to start than this few files cost to check. */
export function threadArguments(fileCount) {
  return fileCount <= FEW_FILES ? ['--threads=2'] : []
}
