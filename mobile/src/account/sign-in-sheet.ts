// Imported only at a sign-in, as the package needs its native part once it loads. A file of our own, as
// Metro's dev server can't import() a package from pnpm's store.
export { openAuthSessionAsync } from 'expo-web-browser'
