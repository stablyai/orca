import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onSystemResume } from './system-power-lifecycle'
import { registerSystemResumeBroadcast } from './system-resume-broadcast'

describe('onSystemResume', () => {
  const cleanups: (() => void)[] = []

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
  })

  it('fans out OS resumes through one shared powerMonitor listener without firing on subscribe', () => {
    const powerSource = new EventEmitter()
    cleanups.push(
      registerSystemResumeBroadcast({ resumeSource: powerSource, getWindows: () => [] })
    )

    const calls: string[] = []
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    cleanups.push(() => errorSpy.mockRestore())

    const stopFirst = onSystemResume(() => calls.push('first'))
    cleanups.push(stopFirst)
    cleanups.push(
      onSystemResume(() => {
        calls.push('throws')
        throw new Error('boom')
      })
    )
    cleanups.push(onSystemResume(() => calls.push('third')))

    expect(powerSource.listenerCount('resume')).toBe(1)
    expect(calls).toEqual([])

    powerSource.emit('resume')
    expect(calls).toEqual(['first', 'throws', 'third'])

    stopFirst()
    powerSource.emit('resume')
    expect(calls).toEqual(['first', 'throws', 'third', 'throws', 'third'])
  })
})
