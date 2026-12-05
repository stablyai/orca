import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { Office } from '../../../../shared/offices/office-record'

/** Deletes an office and its chat; the sessions it started stay in their workspace. Undo puts it back. */
export function deleteOfficeWithUndo(office: Office): void {
  useAppStore.getState().deleteOffice(office.id)
  toast(translate('office.deleted', 'Deleted {{name}}', { name: office.name }), {
    description: translate(
      'office.deletedDescription',
      'Its sessions stay in their workspace and in session history.'
    ),
    action: {
      label: translate('office.undo', 'Undo'),
      onClick: () => useAppStore.getState().restoreOffice(office)
    }
  })
}
