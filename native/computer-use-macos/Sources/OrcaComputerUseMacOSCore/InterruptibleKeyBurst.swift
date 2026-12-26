import Foundation

/// Posts a run of key events so a stop can end it, but only where no key is down, so a stop never leaves one held.
public enum InterruptibleKeyBurst {
    public static let eventsPerCheck = 64
    /// Short bursts go out at once; longer ones pause between checks so a stop has something left to prevent.
    public static let pacedFromEvents = 256
    public static let pauseMicroseconds: UInt32 = 2_000

    /// Returns false when stopped before every event was posted.
    public static func post<Event>(
        _ events: [Event],
        isKeyDown: (Event) -> Bool,
        post: (Event) -> Void,
        shouldStop: () -> Bool,
        pause: () -> Void = { usleep(pauseMicroseconds) }
    ) -> Bool {
        if events.isEmpty { return true }
        if shouldStop() { return false }
        let paced = events.count >= pacedFromEvents
        var held = 0
        var sinceCheck = 0
        for (index, event) in events.enumerated() {
            post(event)
            held = isKeyDown(event) ? held + 1 : max(held - 1, 0)
            sinceCheck += 1
            guard held == 0, sinceCheck >= eventsPerCheck, index < events.count - 1 else { continue }
            sinceCheck = 0
            if shouldStop() { return false }
            if paced { pause() }
        }
        return true
    }
}
