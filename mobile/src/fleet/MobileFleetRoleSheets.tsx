import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileFleetActions } from './use-mobile-fleet-actions'

/** Confirms turning a remote host into a fleet worker, or stopping one (it drains first). */
export function MobileFleetRoleSheets({ actions }: { actions: MobileFleetActions }) {
  const t = useMobileTranslation()
  const { sheet, close } = actions
  return (
    <>
      <ConfirmModal
        visible={sheet?.kind === 'useAsWorker'}
        title={
          sheet?.kind === 'useAsWorker'
            ? t('fleet.role.useTitle', 'Use {{name}} as a fleet worker?', {
                name: sheet.host.name
              })
            : ''
        }
        message={t(
          'fleet.role.useDescription',
          'It stays a remote host you can open. The coordinator may also start workers there when they fit. A re-pair under another key ends this.'
        )}
        confirmLabel={t('fleet.role.useConfirm', 'Use as fleet worker')}
        onCancel={close}
        onConfirm={() => {
          if (sheet?.kind === 'useAsWorker') {
            void actions.useAsWorker(sheet.host)
          }
          close()
        }}
      />
      <ConfirmModal
        visible={sheet?.kind === 'stopWorker'}
        title={
          sheet?.kind === 'stopWorker'
            ? t('fleet.role.stopTitle', 'Stop using {{name}} as a fleet worker?', {
                name: sheet.host.name
              })
            : ''
        }
        message={t(
          'fleet.role.stopDescription',
          'No new work goes there. Its workers move to other hosts at their next turn end, or finish there; then it is a remote host only.'
        )}
        confirmLabel={t('fleet.role.stopConfirm', 'Stop using as worker')}
        destructive
        onCancel={close}
        onConfirm={() => {
          if (sheet?.kind === 'stopWorker') {
            void actions.stopWorker(sheet.host)
          }
          close()
        }}
      />
    </>
  )
}
