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
    // Said once, in the header; the composer says what it means for the message.
    const saidOnce = async (reason) => {
      await shown(`${reason} — tap to retry`).waitFor({ timeout: 2_000 })
      const said = await page.getByText(reason).locator('visible=true').count()
      if (said !== 1) {
        throw new Error(`"${reason}" is on the page ${said} times`)
      }
      // The header's button holds it, so a screen reader that lands there hears it.
      await page.getByRole('button', { name: reason }).waitFor({ timeout: 2_000 })
      await shown('Sends when Mock Mac is back').waitFor({ timeout: 2_000 })
      // The composer's Reconnect and the header's line both redial, since a terminal has only the header.
      for (const button of [
        page.getByRole('button', { name: 'Reconnect', exact: true }),
        page.getByRole('button', { name: reason })
      ]) {
        const nudged = once(ctx.calls, 'notify.foreground')
        await button.click()
        const [{ reason: nudge }] = await nudged
        if (nudge !== 'app-resume') {
          throw new Error(`Reconnect asked the shell for "${nudge}"`)
        }
      }
    }
    await shown('why is my deploy failing?').waitFor()

    // Relay's word on the computer itself does not wait, on a page that saw no outage before.
    await post({ ...lost, reconnectAttempt: 1, relayHostReachability: 'host-offline' })
    await saidOnce('Mock Mac is offline')
    await post({ reconnectAttempt: 0 })
    await page.getByText('Mock Mac is offline').waitFor({ state: 'detached' })
    // Past the hold after an outage, in which the next drop would count as the same one.
    await page.waitForTimeout(3_500)

    // Quick failures warn of nothing for five seconds, and then once.
    const lostAt = Date.now()
    await post({ ...lost, reconnectAttempt: 4, relayHostReachability: 'unreachable' })
    while (Date.now() - lostAt < 4_500) {
      for (const warning of ["Can't reach Relay", "Can't connect", 'Mock Mac is offline']) {
        if (await page.getByText(warning).count()) {
          throw new Error(`"${warning}" shows ${Date.now() - lostAt} ms after a drop`)
        }
      }
      await page.waitForTimeout(100)
    }
    await saidOnce("Can't reach Relay")
  }
})
