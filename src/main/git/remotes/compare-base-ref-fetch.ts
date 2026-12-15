type GitExec = (args: string[]) => Promise<{ stdout: string }>

export async function localCompareBase(
  gitExec: GitExec,
  compareBaseRef: string | undefined
): Promise<{ compareBaseRef?: string }> {
  if (!compareBaseRef) {
    return {}
  }
  try {
    const { stdout } = await gitExec(['rev-parse', '--verify', `${compareBaseRef}^{commit}`])
    return stdout.trim() ? { compareBaseRef } : {}
  } catch {
    return {}
  }
}

export async function fetchReviewHead<T>(
  fetchHead: (baseRefspec?: string) => Promise<T>,
  gitExec: GitExec,
  baseBranch: string,
  compareBaseRef: string | undefined
): Promise<{ head: T; compareBaseRef?: string }> {
  if (!compareBaseRef) {
    return { head: await fetchHead() }
  }
  const source = `refs/heads/${baseBranch}`
  try {
    const head = await fetchHead(`+${source}:${compareBaseRef}`)
    return { head, compareBaseRef }
  } catch (error) {
    // Only retry a rejected target. The command in Error.message can contain both refspecs.
    const detail =
      error && typeof error === 'object' && 'stderr' in error
        ? String(error.stderr)
        : error instanceof Error
          ? error.message
          : String(error)
    const refs = detail.split(/[\s'":]+/)
    if (!refs.includes(source) && !refs.includes(compareBaseRef)) {
      throw error
    }
    const head = await fetchHead()
    return { head, ...(await localCompareBase(gitExec, compareBaseRef)) }
  }
}
