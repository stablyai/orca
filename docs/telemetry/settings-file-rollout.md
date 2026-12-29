# Settings File Rollout

`settings.json` decides a profile's portable settings when the `settings-file` rollout flag is on. The flag is read once per launch. Prerelease builds have it on; stable builds have it off until the flag admits them.

While it is off, a profile that never used the file is untouched. The profile database always keeps the last value of every setting, so turning the file off never loses one.

**Paused at step 0.** The setting names changed after 1.4.322, so the hold at step 0 restarts from the first prerelease with the new names. Never set `minVersion` to 1.4.322 or lower: that release writes the old names.

## Changing the percentage

The flag lives in the `rollout.flags` block of `nudge.json`, served from `orca.dev/whats-new/nudge.json`:

```json
"settings-file": { "state": "on", "percent": 5, "minVersion": "<first stable release with the new names>" }
```

An install picks up a new value when it next polls, and uses it from the launch after that.

| Step | Stable installs | Hold    |
| ---- | --------------- | ------- |
| 0    | 0% (prerelease) | 2 days  |
| 1    | 1%              | 2 days  |
| 2    | 5%              | 2 days  |
| 3    | 25%             | 3 days  |
| 4    | 50%             | 3 days  |
| 5    | 100%            | 2 weeks |

After step 5, add the flag to `BAKED_ON` so remote servers and offline installs, which never receive the block, use the file too. Then drop the rollout note from the settings docs.

## Setting names

The file has its own names, such as `terminal.fontSize`, set in `portable-settings.ts`; the profile database, remote servers and mobile keep Orca's keys. Lines written with those keys by earlier builds still work, and Orca renames them where they stand. An earlier prerelease build that opens a renamed file shows defaults, and changes made in it are dropped, until it is updated; the file keeps the settings. Don't turn the flag off for someone in that state, because the profile then holds the defaults.

## Go or stop

Continue only if all of these hold for the current step:

- `write_failed` is under 1% of reporting installs, and `unreadable` is under 0.5%. Read-only setups are expected but rare.
- Launch time and crash rate for admitted installs match the rest of the same version.
- No report of a setting that reset or changed by itself.

```sql
SELECT
  properties.app_version AS version,
  properties.platform AS platform,
  uniq(distinct_id) AS installs,
  uniqIf(distinct_id, properties.state = 'unreadable') AS unreadable,
  uniqIf(distinct_id, properties.write_failed) AS write_failed,
  uniqIf(distinct_id, properties.changes_waiting) AS changes_waiting,
  uniqIf(distinct_id, properties.has_invalid_keys) AS invalid_keys
FROM events
WHERE event = 'settings_file_status' AND timestamp >= now() - INTERVAL 1 DAY
GROUP BY version, platform
ORDER BY version DESC, platform
```

## Turning it off

Set `"state": "off"`. Installs keep their current settings and stop reading and writing the file from their next launch after polling. Changes made while it is off are saved to the file if it is turned on again. Reverting the code is also safe: older builds ignore the file and use the database.

On one machine, launch with `ORCA_SETTINGS_FILE=0` to turn it off or `ORCA_SETTINGS_FILE=1` to turn it on.
