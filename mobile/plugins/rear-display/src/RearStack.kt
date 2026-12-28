package dev.orca.app.rear

internal data class BoardTask(val id: String, val display: String)

// Ignore layer history, splash windows and similarly named activities.
internal fun isBoardOutput(line: String, pkg: String): Boolean =
  "Output Layer " in line && "($pkg/$pkg.RearActivity#" in line

// Fail closed if the clock is not the sole visible task on the physical rear display.
internal class RearStack(private val pkg: String, private val behindClock: String?) {
  private val root = Regex("""^RootTask id=(\d+) .*?displayId=(\d+)\b""")
  private val home = "com.xiaomi.subscreencenter"
  private var current: BoardTask? = null
  private val matches = mutableListOf<BoardTask>()
  private var clock = false
  private var conflict = false

  fun read(line: String) {
    if (line.startsWith("RootTask ")) {
      current = root.find(line)?.let { BoardTask(it.groupValues[1], it.groupValues[2]) }
      return
    }
    val task = current ?: return
    val entry = line.trimStart()
    if (!entry.startsWith("taskId=")) return
    val component = entry.substringAfter(": ", "").substringBefore(' ')
    val visible = " visible=true " in entry
    val owner = " userId=0 " in entry
    if (behindClock != null) {
      if (task.display != behindClock) return
      if (visible) {
        if (owner && !clock && (component == "$home/$home.SubScreenLauncher" ||
            component == "$home/.SubScreenLauncher") &&
            ("topActivity=ComponentInfo{$home/$home.SubScreenLauncher}" in entry ||
             "topActivity=ComponentInfo{$home/.SubScreenLauncher}" in entry)) {
          clock = true
        } else {
          conflict = true
        }
        return
      }
      if (" visible=false " !in entry) {
        conflict = true
        return
      }
    } else if (!visible) return

    if (owner && entry.startsWith("taskId=${task.id}: ") &&
        (component == "$pkg/$pkg.RearActivity" || component == "$pkg/.RearActivity") &&
        ("topActivity=ComponentInfo{$pkg/$pkg.RearActivity}" in entry ||
         "topActivity=ComponentInfo{$pkg/.RearActivity}" in entry)) {
      matches.add(task)
    }
  }

  fun board(): BoardTask? {
    if (conflict || (behindClock != null && !clock)) return null
    return matches.singleOrNull()
  }
}
