package dev.orca.wear

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Debug builds only. `adb shell am broadcast -n dev.orca.app/dev.orca.wear.DebugSeedReceiver`
 * stores a fixture snapshot stamped with the current time, as if the phone had just sent it.
 * `--ez empty true` clears the cache instead, to show the no-data screen.
 */
class DebugSeedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.getBooleanExtra("empty", false)) {
            context.applicationContext.getSharedPreferences("orca_snapshot", Context.MODE_PRIVATE).edit().clear().apply()
            return
        }
        SnapshotStore.save(context, DebugFixture.snapshot(System.currentTimeMillis()))
    }
}

object DebugFixture {
    fun snapshot(now: Long): WatchSnapshot = WatchSnapshot(
        v = SNAPSHOT_VERSION,
        generatedAt = now,
        hosts = listOf(
            WatchHost("h1", "studio", HostConnection.CONNECTED),
            WatchHost("h2", "build-box", HostConnection.CONNECTED),
        ),
        sessions = listOf(
            WatchSession("h1|chat|s1", "h1", "Fix login redirect", "claude", "api", SessionStatus.NEEDS_INPUT, "Run the test suite?", now - 90_000, "p1"),
            WatchSession("h2|chat|s2", "h2", "Migrate settings store", "codex", "mobile", SessionStatus.NEEDS_INPUT, "Delete the old table?", now - 240_000, "p2"),
            WatchSession("h1|term|t1", "h1", "Build web bundle", "claude", "web", SessionStatus.WORKING, "Compiling 412 modules", now - 15_000),
            WatchSession("h2|chat|s3", "h2", "Review parser PR", "claude", "core", SessionStatus.DONE, "3 comments left", now - 1_800_000),
            WatchSession("h1|chat|s4", "h1", "Draft release notes", "codex", "docs", SessionStatus.IDLE, null, now - 7_200_000),
        ),
        prompts = listOf(
            WatchPrompt("p1", "h1|chat|s1", "Allow Bash?", "npm test"),
            WatchPrompt("p2", "h2|chat|s2", "Allow Edit?", "drop table legacy_settings"),
        ),
    )
}
