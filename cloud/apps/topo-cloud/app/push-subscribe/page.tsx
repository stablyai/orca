import { redirect } from 'next/navigation'
import { currentWebUser } from '../../src/web/current-web-user'
import { PushSubscribePanel } from './push-subscribe-panel'

export const dynamic = 'force-dynamic'

export default async function PushSubscribePage() {
  const user = await currentWebUser()
  if (!user) {
    redirect('/sign-in?next=/push-subscribe')
  }
  const vapidPublicKey = process.env.TOPO_PUSH_VAPID_PUBLIC_KEY ?? null

  return (
    <main className="card wide">
      <div className="brand">Topo Cloud</div>
      <h1>Notificaciones push</h1>
      <p className="muted">
        Recibe notificaciones de Topo en este teléfono, entregadas a través de uno de tus hosts ya
        vinculados.
      </p>
      {vapidPublicKey ? (
        <PushSubscribePanel vapidPublicKey={vapidPublicKey} />
      ) : (
        <div className="alert error" role="alert">
          Las notificaciones push todavía no están configuradas en Topo Cloud.
        </div>
      )}
      <p className="switch">
        <a href="/account">Volver a tu cuenta</a>
      </p>
    </main>
  )
}
