import { MiddleEllipsisLabel } from '@/components/new-workspace/run-target/MiddleEllipsisLabel'

const LONGEST_TAIL = 10
const SHORTEST_TAIL = 4

/** Characters kept after the "…": the branch's last word when it is short enough. */
function branchTailLength(name: string): number {
  const lastWord = /[-_./]([^-_./]+)$/.exec(name)?.[1] ?? ''
  return lastWord.length >= SHORTEST_TAIL && lastWord.length <= LONGEST_TAIL
    ? lastWord.length
    : LONGEST_TAIL
}

/** A branch name that loses its middle when it does not fit; its owner's title has it whole. */
export function PullRequestBranchName({ name }: { name: string }): React.JSX.Element {
  return (
    <span className="relative block min-w-0 overflow-hidden whitespace-pre">
      {/* The whole name sets the width, so a cut never shrinks its own box. */}
      <span className="invisible" aria-hidden="true">
        {name}
      </span>
      <span className="absolute inset-0 flex text-left">
        <MiddleEllipsisLabel text={name} tailLength={branchTailLength(name)} />
      </span>
    </span>
  )
}
