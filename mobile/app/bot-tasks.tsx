import { Stack } from 'expo-router'
import { MobileBotTasksScreen } from '../src/bots/tasks/MobileBotTasksScreen'

export default function BotTasksRoute(): React.JSX.Element {
  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <MobileBotTasksScreen />
    </>
  )
}
