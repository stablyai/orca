import { once } from 'node:events'

// React Compiler once kept the first reading, so an open chat never said why its connection was lost.
export const outageReasonScenario = (encodedWorktree) => ({
  id: 'session-outage-reason',
  routes: ['/h/[hostId]/session/[worktreeId]'],
  initialRoute: {
    pathname: `/h/mock-host/session/${encodedWorktree}`,
    params: { name: 'manta-1' }
  },
  initialStorage: { 'orca:defaultSessionView': 'chat' },
  mockOptions: { nativeChat: { enabled: true, chatAgent: 'omp' } },
  async run(ctx) {
    const { page } = ctx
    const shown = (text) => page.getByText(text, { exact: true }).locator('visible=true').first()
    const post = (connection) =>
      ctx.post({ type: 'state', connection: { ...ctx.connection, ...connection } })
    const lost = {
      state: 'reconnecting',
      lastConnectedAt: Date.now(),
      activePath: 'relay',
      pendingPath: null
    }
    // The header has the state in a word; the card above the message box says the rest, with the way on.
    const said = async (sentence) => {
      await page.getByRole('button', { name: 'Offline' }).waitFor({ timeout: 2_000 })
      await shown(sentence).waitFor({ timeout: 2_000 })
      const reconnects = page.getByRole('button', { name: 'Reconnect' })
      if ((await reconnects.count()) !== 1) {
        throw new Error(`Reconnect is on the page ${await reconnects.count()} times`)
      }
      const nudged = once(ctx.calls, 'notify.foreground')
      await reconnects.click()
      const [{ reason: nudge }] = await nudged
      if (nudge !== 'app-resume') {
        throw new Error(`Reconnect asked the shell for "${nudge}"`)
      }
    }
    await shown('why is my deploy failing?').waitFor()

    // Relay's word on the computer itself does not wait, on a page that saw no outage before.
    await post({ ...lost, reconnectAttempt: 1, relayHostReachability: 'host-offline' })
    await said('Sends when Mock Mac is back.')
    await post({ reconnectAttempt: 0 })
    await page.getByText('Sends when Mock Mac is back').waitFor({ state: 'detached' })
    // Past the hold after an outage, in which the next drop would count as the same one.
    await page.waitForTimeout(3_500)

    // Quick failures warn of nothing for five seconds, and then once.
    const lostAt = Date.now()
    await post({ ...lost, reconnectAttempt: 4, relayHostReachability: 'unreachable' })
    const warnings = page.getByText(/Can't reach Relay|Can't connect|Offline/i)
    while (Date.now() - lostAt < 4_500) {
      const count = await warnings.count()
      const elapsed = Date.now() - lostAt
      // A slow read can land after the five seconds, when the warning is due.
      if (count > 0 && elapsed < 5_000) {
        throw new Error(
          `"${await warnings.first().textContent()}" shows ${elapsed} ms after a drop`
        )
      }
      await page.waitForTimeout(100)
    }
    await said("Can't reach Relay. Sends when Mock Mac is back.")
  }
})
