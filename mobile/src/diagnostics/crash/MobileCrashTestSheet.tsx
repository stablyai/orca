import { useState } from 'react'
import { OrcaCrashCapture } from '../../../modules/orca-crash-capture/src'
import { ActionSheetModal } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

export const CRASH_TEST_TAPS = 7

// A repeat on one build is asked about once, so each test crash is its own.
const testRun = (): string => Math.random().toString(36).slice(2, 6)

function BrokenScreen({ run }: { run: string }): never {
  throw new Error(`Quibo crash test: screen render ${run}`)
}

/** Forces each kind of crash on a release build; opened by tapping About's version seven times. */
export function MobileCrashTestSheet({
  visible,
  onClose
}: {
  visible: boolean
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const [broken, setBroken] = useState<string | null>(null)
  if (broken !== null) {
    return <BrokenScreen run={broken} />
  }
  return (
    <ActionSheetModal
      visible={visible}
      title={t('crashReport.test.title', 'Crash test')}
      message={t(
        'crashReport.test.message',
        'For checking crash reports. Each one breaks the app on purpose.'
      )}
      centeredTitle
      onClose={onClose}
      actions={[
        {
          id: 'screen',
          label: t('crashReport.test.screen', 'Break this screen'),
          destructive: true,
          closeBeforePress: true,
          onPress: () => setBroken(testRun())
        },
        ...(OrcaCrashCapture
          ? [
              {
                id: 'native',
                label: t('crashReport.test.native', 'Crash native code'),
                destructive: true,
                onPress: () => OrcaCrashCapture?.crashForTest()
              }
            ]
          : []),
        {
          id: 'app',
          label: t('crashReport.test.app', 'Crash the app'),
          destructive: true,
          onPress: () => {
            // Outside React, so no boundary catches it and React Native ends the process.
            setTimeout(() => {
              throw new Error(`Quibo crash test: fatal JS error ${testRun()}`)
            }, 0)
          }
        }
      ]}
    />
  )
}
