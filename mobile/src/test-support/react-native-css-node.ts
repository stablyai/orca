// Node stand-in for react-native-css's runtime: styled() returns the component as is, and the colour
// scheme is a no-op (tests read colours through the app's own scheme store).
export function styled<T>(component: T): T {
  return component
}

export const colorScheme = {
  get: (): 'light' | 'dark' => 'light',
  set: (_scheme: 'light' | 'dark'): void => {}
}
