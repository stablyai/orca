import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import type { ConnectorPluginSignIn } from '#shared/connector-bot-plugin-contract'
import { PluginSignInStep } from './PluginSignInStep'

const LINK = 'https://chat.example.com/connect/4f2a'

const shown = (signIn: Omit<ConnectorPluginSignIn, 'status' | 'signIn'>) =>
  defineFixture({
    width: 460,
    render: () => (
      <Dialog open>
        <DialogContent className="sm:max-w-[456px]">
          <PluginSignInStep
            service="Acme Chat"
            title="Connect Scout to Acme Chat"
            signIn={{ status: 'signing-in', signIn: 'sample', ...signIn }}
            onUnsavedChange={() => undefined}
            onAnswer={() => undefined}
            onClose={() => undefined}
          />
        </DialogContent>
      </Dialog>
    )
  })

export const scan = shown({
  step: { qr: LINK, link: LINK, text: 'Scan with your phone, or open the link.', leftMs: 60_000 }
})
export const expired = shown({ step: { qr: LINK, link: LINK, leftMs: 0 } })
export const code = shown({
  step: { code: 'KX7F-29QP', link: LINK, text: 'Type this code in on your phone.' }
})
export const takeOver = shown({
  step: { text: 'Another program uses this bot. Take it over?' },
  ask: { id: 'a1', fields: [] }
})
export const scanOrPaste = shown({
  step: { qr: LINK, text: 'Scan the code, or paste a token.' },
  ask: { id: 'a2', fields: [{ key: 'token', title: 'Token', secret: true }] }
})
