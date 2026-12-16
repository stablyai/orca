#[repr(C)]
struct MemoryStatusEx {
    length: u32,
    load: u32,
    total_physical: u64,
    available_physical: u64,
    total_commit: u64,
    available_commit: u64,
    total_virtual: u64,
    available_virtual: u64,
    available_extended_virtual: u64,
}

#[link(name = "kernel32")]
extern "system" {
    fn GlobalMemoryStatusEx(status: *mut MemoryStatusEx) -> i32;
}

pub fn run_if_requested() {
    if std::env::args_os().nth(1).as_deref()
        != Some(std::ffi::OsStr::new("--orca-host-memory"))
    {
        return;
    }
    let mut status = MemoryStatusEx {
        length: std::mem::size_of::<MemoryStatusEx>() as u32,
        load: 0,
        total_physical: 0,
        available_physical: 0,
        total_commit: 0,
        available_commit: 0,
        total_virtual: 0,
        available_virtual: 0,
        available_extended_virtual: 0,
    };
    // SAFETY: the initialized buffer uses the documented MEMORYSTATUSEX C layout and length.
    if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
        crate::fail("Unable to query Windows host memory");
    }
    println!(
        "{} {} {} {}",
        status.total_physical, status.available_physical, status.total_commit, status.available_commit
    );
    std::process::exit(0);
}
