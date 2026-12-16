import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { SidebarSectionHeader } from '@/components/sidebar/SidebarSectionHeader'
import { AssistantRow } from './AssistantRow'

/** Agents pinned to the sidebar, each with its own chats; absent until one is pinned. */
export function SidebarAssistantsSection(): React.JSX.Element | null {
  const t = useTranslate()
  const assistants = useAppStoreKey('settings', (settings) => settings?.assistants)
  if (!assistants?.length) {
    return null
  }
  return (
    <section data-sidebar-assistants="" className="flex shrink-0 flex-col px-1 pb-1">
      <SidebarSectionHeader
        title={t('assistants.title', 'Assistants')}
        sectionId="assistants"
        actions={null}
      />
      {assistants.map((assistant) => (
        <AssistantRow key={assistant.id} assistant={assistant} />
      ))}
    </section>
  )
}
