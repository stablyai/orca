import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ChatApproval } from '#shared/native-chat/input/native-chat-interactive-prompt'
import { NativeChatApprovalCard } from './NativeChatApprovalCard'

const DIFF = `@@ -5,12 +5,14 @@
 export function CheckoutTotals({ parcel, subtotal }: Props) {
-  const total = subtotal + rateFor(parcel).price
+  const rate = rateFor(parcel)
+  const total = subtotal + rate.price
   return (
     <dl className="totals">
-      <dt>Shipping</dt>
+      <dt>{rate.label}</dt>
       <dd>{formatPrice(rate.price)}</dd>
+      {rate.express ? <dd className="note">Arrives tomorrow</dd> : null}
     </dl>`
const PATH = 'src/checkout/components/CheckoutTotals.tsx'

const REPLY = {
  optionId: 'deny',
  value: '',
  disabled: false,
  onChange: () => {},
  onSend: () => {},
  placeholder: 'Or tell Claude what to do instead…',
  sendLabel: 'Deny and tell Claude'
}

function Card({ title, detail }: { title: string; detail: string }): React.JSX.Element {
  const approval: ChatApproval = {
    title,
    detail,
    options: [
      { label: 'Allow', send: 'allow' },
      { label: 'Allow for this session', send: 'session' },
      { label: 'Deny', send: 'deny' }
    ]
  }
  return (
    <NativeChatApprovalCard
      approval={approval}
      onChoose={() => {}}
      onCancel={() => {}}
      declineWords={REPLY}
    />
  )
}

function Cards(): React.JSX.Element {
  return (
    <div className="native-chat-appearance space-y-3 bg-chat-pane p-3">
      <Card title="Allow Edit?" detail={`edit ${PATH}\n\n${DIFF}`} />
      <Card title="Allow Edit?" detail={`edit ${PATH} (every match)\n\n${DIFF}`} />
      <Card title={PATH} detail={DIFF} />
    </div>
  )
}

export const preview = defineFixture({ width: 620, render: () => <Cards /> })
export const previewNarrow = defineFixture({ width: 360, render: () => <Cards /> })
export const detailsOpen = defineFixture({
  width: 620,
  render: () => <Card title="Allow Edit?" detail={`edit ${PATH}\n\n${DIFF}`} />,
  interact: (frame) => {
    ;[...frame.querySelectorAll<HTMLElement>('button')]
      .find((button) => button.textContent?.includes('Details'))
      ?.click()
  }
})
