import { expect, it } from 'vitest'
import { didDaemonStartupFallBack, noteDaemonStartupFallback } from './daemon-startup-fallback'

it('remembers that startup fell back to in-process terminals', () => {
  expect(didDaemonStartupFallBack()).toBe(false)
  noteDaemonStartupFallback()
  expect(didDaemonStartupFallBack()).toBe(true)
})
