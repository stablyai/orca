import type { HandlerContext } from '../dispatch/dispatch'

/** Names the host that publishes, as paired Settings lists it; older hosts answer without it. */
export async function readPublishingHostName(ctx: HandlerContext): Promise<string> {
  try {
    const status = await ctx.client.call<{ machineName?: string }>('status.get')
    return status.result.machineName || 'this host'
  } catch {
    return 'this host'
  }
}

/** Not-signed-in recovery for a publishing host, whether it is this desktop or a server. */
export async function publishingHostSignInError(
  ctx: HandlerContext
): Promise<{ message: string; nextSteps: string[] }> {
  const host = await readPublishingHostName(ctx)
  return {
    message: `${host} isn't signed in to Orca.`,
    nextSteps: [
      `In Orca Settings > Orca Account, select ${host} and sign in, or run \`orca auth login\` on ${host}.`
    ]
  }
}
