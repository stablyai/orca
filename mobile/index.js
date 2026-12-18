// Before any module that builds i18next plural rules; kept out of mobile-i18n so desktop tests need no mobile deps.
import './src/i18n/plural-rules-polyfill'
// Headless notification launches do not mount the router layout.
import './src/notifications/dismissal/push-background-dismissal'
import { loadPairedE2EENativeBindings } from './src/transport/encryption/paired-e2ee-native-bindings'
import { providePairedE2EENativeBindings } from './src/transport/encryption/paired-e2ee-native-codec'
import { installFatalJsCrashCapture } from './src/diagnostics/crash/mobile-crash-capture'
import 'expo-router/entry'

// Before the first screen, so a crash during startup is saved too.
installFatalJsCrashCapture()

// Why here: only the app entry may load native modules; tests and desktop code reach the transport.
providePairedE2EENativeBindings(loadPairedE2EENativeBindings)
