type ReflogGit = (argv: string[]) => Promise<{ stdout: string }>

function isCommitReflogSubject(subject: string): boolean {
  return (
    subject.startsWith('commit:') ||
    subject.startsWith('commit (') ||
    subject.startsWith('cherry-pick:')
  )
}

function isLandingOrCommitReflogSubject(subject: string): boolean {
  return (
    isCommitReflogSubject(subject) ||
    subject.startsWith('rebase (finish):') ||
    subject.startsWith('merge ') ||
    subject.startsWith('pull ')
  )
}

function isBranchRenameReflogSubject(subject: string): boolean {
  return subject.startsWith('Branch: renamed ')
}

/**
 * Distinguishes branches whose committed work landed via fast-forward or merge commit
 * from freshly created or reset branches when `aheadOfDefault === 0` and no review is cached.
 */
export function hasBranchReflogCommittedWork(reflogStdout: string, headOid: string): boolean {
  const normalizedHead = headOid.trim().toLowerCase()
  if (!normalizedHead) {
    return false
  }
  const entries: { oid: string; subject: string }[] = []
  for (const line of reflogStdout.split(/\r?\n/)) {
    if (!line) {
      continue
    }
    const separator = line.indexOf('\0')
    if (separator === -1) {
      continue
    }
    const oid = line.slice(0, separator).trim().toLowerCase()
    const subject = line.slice(separator + 1).trim()
    if (oid) {
      entries.push({ oid, subject })
    }
  }
  const oldest = entries.at(-1)
  if (!oldest || oldest.oid === normalizedHead) {
    return false
  }
  // Only count commits newer than the most recent reset so discarded WIP before a reset never qualifies.
  let hasCommitSinceLastReset = false
  for (const entry of entries) {
    if (entry.subject.startsWith('reset:')) {
      break
    }
    if (isCommitReflogSubject(entry.subject)) {
      hasCommitSinceLastReset = true
      break
    }
  }
  if (!hasCommitSinceLastReset) {
    return false
  }
  const latestAtHead = entries.find(
    (entry) => entry.oid === normalizedHead && !isBranchRenameReflogSubject(entry.subject)
  )
  return latestAtHead !== undefined && isLandingOrCommitReflogSubject(latestAtHead.subject)
}

export async function readBranchReflogCommittedWork(
  git: ReflogGit,
  branchName: string,
  headOid: string
): Promise<boolean> {
  try {
    const { stdout } = await git(['log', '-g', '--format=%H%x00%gs', `refs/heads/${branchName}`])
    return hasBranchReflogCommittedWork(stdout, headOid)
  } catch {
    return false
  }
}
