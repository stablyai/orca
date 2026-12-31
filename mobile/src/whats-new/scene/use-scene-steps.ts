import { useEffect, useRef } from 'react'

type SceneStep = readonly [atMs: number, run: () => void]

/** Plays timed steps while `playing`, and drops the rest as soon as it stops or `scene` changes. */
export function useSceneSteps(scene: string, playing: boolean, steps: readonly SceneStep[]): void {
  const latest = useRef(steps)
  useEffect(() => {
    latest.current = steps
  })
  useEffect(() => {
    if (!playing) {
      return
    }
    const timers = latest.current.map(([atMs], index) =>
      setTimeout(() => latest.current[index]?.[1](), atMs)
    )
    return () => timers.forEach(clearTimeout)
  }, [scene, playing])
}
