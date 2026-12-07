import { useAppStore } from '@/store/index'
import { applyArrivedLinkFields, linkFieldsOf } from './link-preference-publication'
import type { LinkPreferenceWriter } from './link-preference-operation'

/** Writes through the store's acknowledged path and reconciles with one committed read applied on arrival. */
export const storeLinkPreferenceWriter: LinkPreferenceWriter = {
  updateSettingsOrThrow: (updates, onAcknowledged) =>
    useAppStore.getState().updateSettingsOrThrow(updates, onAcknowledged),
  reconcile: async (readFor) => {
    try {
      const read = await window.api.settings.getCommitted()
      if (
        !read ||
        typeof read.openLinksInApp !== 'boolean' ||
        typeof read.openLinksInAppPreferencePrompted !== 'boolean' ||
        (read.httpLinkClickBehavior !== 'open' && read.httpLinkClickBehavior !== 'ask')
      ) {
        return null
      }
      applyArrivedLinkFields(useAppStore.setState, read, readFor)
      // The stored fields decide the outcome; the live store may already hold a newer local choice.
      return linkFieldsOf(read)
    } catch {
      return null
    }
  }
}
