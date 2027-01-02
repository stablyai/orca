/** Runs while this app screen is the one in view. A page learns that from the app, which covers it. */
export { useFocusEffect as useAppScreenFocus } from 'expo-router'

/** Whether this app screen is the one in view, from its first render: a launch that reopens a chat mounts Home under it. */
export { useIsFocused as useAppScreenFocused } from 'expo-router'
