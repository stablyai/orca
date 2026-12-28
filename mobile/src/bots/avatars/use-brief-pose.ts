import { useEffect, useState } from 'react'
import type { BotAvatarPose } from '../../../../src/shared/bot-avatar'

/** "Needs you" and "Done" can last for days, so they play this long, then rest on the still. */
const BRIEF_POSE_MS = 10_000

export function useBriefPose(pose: BotAvatarPose | null): BotAvatarPose | null {
  const [ended, setEnded] = useState<BotAvatarPose | null>(null)
  useEffect(() => {
    if (pose === null || pose === 'working') {
      return
    }
    const timer = setTimeout(() => setEnded(pose), BRIEF_POSE_MS)
    return () => {
      clearTimeout(timer)
      setEnded(null)
    }
  }, [pose])
  return pose === ended ? null : pose
}
