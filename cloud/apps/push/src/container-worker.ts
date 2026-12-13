// Entry point for Cloudflare Containers deployment (see wrangler.solo.example.jsonc).
// A tiny edge Worker fronts the actual push server, which keeps running unmodified
// inside the container image built from ./Dockerfile — this file never touches the
// push logic itself.
//
// NOTE: the Containers product and the `@cloudflare/containers` SDK shape below
// could not be verified against a live `wrangler`/Cloudflare account from this
// environment (no network access here). Validate this file with `wrangler dev`
// against a real Cloudflare account before the first deploy, and adjust to
// whatever the current SDK actually exposes.
import { Container, getContainer } from '@cloudflare/containers'

type Env = {
  PUSH_CONTAINER: DurableObjectNamespace<PushContainer>
  TOPO_PUSH_PUBLIC_URL: string
  TOPO_PUSH_FCM_PROJECT_ID?: string
  TOPO_PUSH_APNS_KEY?: string
  TOPO_PUSH_APNS_KEY_ID?: string
  TOPO_PUSH_APPLE_TEAM_ID?: string
  TOPO_PUSH_APNS_TOPIC?: string
  TOPO_PUSH_VAPID_PUBLIC_KEY?: string
  TOPO_PUSH_VAPID_PRIVATE_KEY?: string
  TOPO_PUSH_VAPID_SUBJECT?: string
  TOPO_PUSH_TURSO_URL: string
  TOPO_PUSH_TURSO_AUTH_TOKEN: string
}

export class PushContainer extends Container<Env> {
  defaultPort = 8080
  // The durable delivery worker inside apps/push processes a retry queue on its own
  // schedule, not only in response to incoming HTTP requests — keep the instance
  // alive well past Containers' usual idle eviction so retries still fire. If this
  // turns out not to hold a long-idle instance open in practice, add a Cron Trigger
  // that pings /health every minute to keep it warm instead.
  sleepAfter = '1h'

  // Forwards the Worker's own vars/secrets into the container process's environment,
  // matching what cloud/apps/push/src/config.ts reads.
  override envVars = {
    TOPO_PUSH_PUBLIC_URL: this.env.TOPO_PUSH_PUBLIC_URL,
    TOPO_PUSH_TURSO_URL: this.env.TOPO_PUSH_TURSO_URL,
    TOPO_PUSH_TURSO_AUTH_TOKEN: this.env.TOPO_PUSH_TURSO_AUTH_TOKEN,
    ...(this.env.TOPO_PUSH_FCM_PROJECT_ID ? { TOPO_PUSH_FCM_PROJECT_ID: this.env.TOPO_PUSH_FCM_PROJECT_ID } : {}),
    ...(this.env.TOPO_PUSH_APNS_KEY
      ? {
          TOPO_PUSH_APNS_KEY: this.env.TOPO_PUSH_APNS_KEY,
          TOPO_PUSH_APNS_KEY_ID: this.env.TOPO_PUSH_APNS_KEY_ID ?? '',
          TOPO_PUSH_APPLE_TEAM_ID: this.env.TOPO_PUSH_APPLE_TEAM_ID ?? ''
        }
      : {}),
    ...(this.env.TOPO_PUSH_APNS_TOPIC ? { TOPO_PUSH_APNS_TOPIC: this.env.TOPO_PUSH_APNS_TOPIC } : {}),
    ...(this.env.TOPO_PUSH_VAPID_PUBLIC_KEY
      ? {
          TOPO_PUSH_VAPID_PUBLIC_KEY: this.env.TOPO_PUSH_VAPID_PUBLIC_KEY,
          TOPO_PUSH_VAPID_PRIVATE_KEY: this.env.TOPO_PUSH_VAPID_PRIVATE_KEY ?? '',
          TOPO_PUSH_VAPID_SUBJECT: this.env.TOPO_PUSH_VAPID_SUBJECT ?? ''
        }
      : {})
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Single shared instance: push has one logical gateway, not one container per caller.
    const container = getContainer(env.PUSH_CONTAINER, 'topo-push')
    return container.fetch(request)
  }
}
